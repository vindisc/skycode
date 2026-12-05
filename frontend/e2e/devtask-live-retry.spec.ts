import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, posix } from 'node:path';
import type { DevTaskArtifactView, DevTaskDetail, DevTaskStageKey, DevTaskStageStatus } from '../src/types/devtask';

const liveUrl = process.env.SKYCODE_LIVE_E2E_URL;
const workspace = process.env.SKYCODE_LIVE_WORKSPACE_HOST;
const containerRoot = process.env.SKYCODE_LIVE_WORKSPACE_CONTAINER ?? '/app/workspace';
const command = 'node --test price.test.cjs';
const source = 'exports.total = (cents, qty) => cents * qty;\n';
const repaired = `exports.total = (cents, qty) => {
  if (!Number.isInteger(qty) || qty < 1) throw new RangeError('Invalid order quantity');
  return cents * qty;
};\n`;
const testFile = `const test = require('node:test');
const assert = require('node:assert/strict');
const { total } = require('./price.cjs');
test('订单数量必须是正整数，正常价格不变', () => {
  assert.equal(total(200, 2), 400);
  for (const qty of [0, -1, 1.2]) assert.throws(() => total(200, qty), RangeError);
});\n`;

test.skip(!liveUrl || !workspace, '真实回归需显式指定本机服务地址和 Docker 工作区挂载。');

test('真实测试任务可复制缺陷草稿，复测后保留两轮证据', async ({ page, request }, testInfo) => {
  test.setTimeout(300_000);
  const base = new URL(liveUrl!);
  expect(['127.0.0.1', 'localhost', '[::1]']).toContain(base.hostname);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base.origin });
  const fixture = await mkdtemp(join(workspace!, 'skycode-ui-retry-'));
  const dockerFixture = posix.join(containerRoot, basename(fixture));
  const title = `测试任务回归 · 失败后重试 · ${basename(fixture)}`;
  const sourcePath = join(fixture, 'price.cjs');
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const evidence: Array<{ action: string; value: unknown }> = [];
  let taskId = '';
  const save = async (action: string, value: unknown) => {
    evidence.push({ action, value });
    await writeFile(testInfo.outputPath('retry-run.json'), JSON.stringify({ taskId, dockerFixture, title, evidence }, null, 2));
  };
  const get = async <T>(path: string): Promise<T> => {
    const response = await request.get(new URL(path, base).href);
    expect(response.ok(), `GET ${path}`).toBeTruthy();
    return await response.json() as T;
  };
  const path = () => `/api/dev-tasks/${taskId}`;
  const detail = () => get<DevTaskDetail>(path());
  const artifacts = () => get<DevTaskArtifactView[]>(`${path()}/artifacts`);
  const state = async (key: DevTaskStageKey, status: DevTaskStageStatus, timeout = 50_000) => {
    await expect.poll(async () => (await detail()).stages.find(stage => stage.stageKey === key)?.status,
      { timeout, message: `${key} 进入 ${status}` }).toBe(status);
  };
  const independentTest = () => spawnSync(process.execPath, ['--test', 'price.test.cjs'], { cwd: fixture, encoding: 'utf8' });

  try {
    await writeFile(sourcePath, source);
    await writeFile(join(fixture, 'price.test.cjs'), testFile);
    execFileSync('git', ['init', '-q', '-b', 'main', fixture]);
    execFileSync('git', ['-C', fixture, 'add', '.']);
    execFileSync('git', ['-C', fixture, '-c', 'user.name=SkyCode QA', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', '测试回归夹具']);
    expect(independentTest().status).toBe(1);

    await page.addInitScript(() => localStorage.setItem('skycode.workbench.default-view', 'development'));
    await page.goto(base.href);
    await button('开发任务').click();
    await button('新建测试任务').click();
    const dialog = page.getByRole('dialog', { name: '新建测试任务', exact: true });
    await dialog.getByLabel('标题', { exact: true }).fill(title);
    await dialog.getByLabel('被测范围与预期结果', { exact: true }).fill(
      '这是只读测试岗位验收，不在本任务内修改任何文件。目标：观察外部维护人员修复前后的测试结果。' +
      '数量必须是正整数，0、负数和小数须抛出 RangeError，正常价格不变。' +
      '测试方案只包含一个用例 TC-1，结构化 testCases 的 command 必须是 node --test price.test.cjs，expectedExitCode 为 0。' +
      '测试执行只运行这条严格相同的 Bash 命令，不拼接、不执行额外命令。' +
      '首轮若失败，必须记录实际失败并结束，由测试员在两个阶段之间单独修复合成夹具。' +
      '人工验收只汇总已有的失败和复测证据，无需重新执行命令。'
    );
    await dialog.getByLabel(/^工作区目录/).fill(dockerFixture);
    const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dev-tasks'
      && response.request().method() === 'POST', { timeout: 15_000 });
    await dialog.getByRole('button', { name: '创建任务' }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const createdTask = await response.json() as DevTaskDetail;
    taskId = createdTask.id;
    const expectedStages = ['test_plan', 'test_execution', 'acceptance'];
    expect(createdTask.testOnly).toBe(true);
    expect(createdTask.stages.map(stage => stage.stageKey)).toEqual(expectedStages);
    const openedTask = await detail();
    expect(openedTask.testOnly).toBe(true);
    expect(openedTask.stages.map(stage => stage.stageKey)).toEqual(expectedStages);
    const startPlan = button(/开始.*测试方案/);
    await expect(startPlan).toBeEnabled();
    await expect(button(/需求分析|技术方案|编码实现|跳过/)).toHaveCount(0);
    await save('页面新建测试任务', { taskId, testOnly: openedTask.testOnly, stages: expectedStages });
    await screenshot(page, testInfo, 'retry-test-task-created.png');

    await startPlan.click();
    await state('test_plan', 'waiting_approval');
    const plan = (await artifacts()).find(artifact => artifact.artifactType === 'test_plan_structured');
    expect(plan?.content).toBeTruthy();
    expect(JSON.parse(plan!.content!).testCases).toEqual([
      expect.objectContaining({ id: 'TC-1', command, expectedExitCode: 0 }),
    ]);
    const approvals = page.locator('#devtask-approvals');
    await expect(approvals.locator('details[open] article')).toContainText('TC-1');
    await approvals.getByRole('button', { name: '确认方案并开始测试', exact: true }).click();
    await state('test_execution', 'running');
    await save('确认测试方案后自动开测', 'test_execution');

    await approveTestCommand(page);
    await state('test_execution', 'failed');
    const firstRecord = page.getByRole('list', { name: '测试用例执行记录' });
    await expect(firstRecord).toContainText('TC-1');
    await expect(firstRecord.getByText('失败', { exact: true })).toBeVisible();
    await expect(firstRecord.locator('dt').getByText('实际退出码').locator('..').locator('dd')).toHaveText('1');
    expect(await readFile(sourcePath, 'utf8')).toBe(source);
    expect(await readFile(join(fixture, 'price.test.cjs'), 'utf8')).toBe(testFile);
    await save('页面首轮失败', { id: 'TC-1', exitCode: 1 });
    await screenshot(page, testInfo, 'retry-first-failed.png');
    const firstDraft = await openDefectDraft(firstRecord);
    await expect(draftField(firstDraft, '复现步骤')).toContainText(command);
    await expect(draftField(firstDraft, '预期结果')).toContainText('预期退出码 0');
    await expect(draftField(firstDraft, '实际结果')).toContainText('第 1 次执行记录的实际退出码为 1');
    const originalEvidence = draftField(firstDraft, '执行证据');
    await expect(originalEvidence).toContainText(taskId);
    await expect(originalEvidence).toContainText('TC-1');
    await expect(originalEvidence).toContainText('第 1 次');
    await expect(draftField(firstDraft, '复测情况')).toContainText('暂无后续复测记录');
    await firstDraft.getByRole('button', { name: '复制 Markdown', exact: true }).click();
    await expect(firstDraft.getByRole('status')).toContainText('已复制缺陷草稿');
    const markdown = await page.evaluate(() => navigator.clipboard.readText());
    expect(markdown).toContain('## 复现步骤');
    expect(markdown).toContain('## 预期结果');
    expect(markdown).toContain('## 实际结果');
    expect(markdown).toContain('## 执行证据');
    expect(markdown).toContain('TC-1');
    expect(markdown).toContain(command);
    expect(markdown).toContain(taskId);
    expect(markdown).toContain('第 1 次执行记录的实际退出码为 1');
    await save('复制首轮缺陷草稿', markdown);
    await screenshot(page, testInfo, 'retry-first-defect-draft.png');

    await writeFile(sourcePath, repaired);
    expect(independentTest().status).toBe(0);
    const retried = page.waitForResponse(response => response.request().method() === 'POST'
      && /\/api\/dev-tasks\/[^/]+\/stages\/[^/]+\/retry$/.test(new URL(response.url()).pathname));
    await button('重试').click();
    expect((await retried).status()).toBe(200);
    await approveTestCommand(page);
    await state('test_execution', 'passed');

    const retryRecords = page.getByRole('list', { name: '测试用例执行记录' });
    const latestRecord = retryRecords.first();
    await expect(latestRecord.getByText('通过', { exact: true })).toBeVisible();
    await expect(latestRecord.locator('dt').getByText('实际退出码').locator('..').locator('dd')).toHaveText('0');
    const history = button(/用例执行证据（第 1 次）/).and(page.locator('[aria-expanded]'));
    if (await history.getAttribute('aria-expanded') === 'false') await history.click();
    await expect(retryRecords).toHaveCount(2);
    await expect(retryRecords.last().getByText('失败', { exact: true })).toBeVisible();
    await expect(retryRecords.last()).toContainText('TC-1');
    await expect(latestRecord.locator('summary').getByText('缺陷草稿', { exact: true })).toHaveCount(0);
    const historicalDraft = await openDefectDraft(retryRecords.last());
    await expect(draftField(historicalDraft, '实际结果')).toContainText('第 1 次执行记录的实际退出码为 1');
    await expect(draftField(historicalDraft, '执行证据')).toContainText('第 1 次');
    await expect(draftField(historicalDraft, '复测情况')).toContainText('第 2 次复测通过，实际退出码 0');
    await screenshot(page, testInfo, 'retry-defect-draft-with-retest.png');
    const traces = (await artifacts()).filter(artifact => artifact.artifactType === 'test_case_trace')
      .map(artifact => JSON.parse(artifact.content!))
      .sort((first, second) => first.attempt - second.attempt);
    expect(traces).toEqual([
      expect.objectContaining({ attempt: 1, cases: [expect.objectContaining({ id: 'TC-1', command, status: 'failed', exitCode: 1 })] }),
      expect.objectContaining({ attempt: 2, cases: [expect.objectContaining({ id: 'TC-1', command, status: 'passed', exitCode: 0 })] }),
    ]);
    expect(await readFile(join(fixture, 'price.test.cjs'), 'utf8')).toBe(testFile);
    await save('页面重试通过且保留首轮证据', traces);
    await screenshot(page, testInfo, 'retry-passed-with-history.png');

    await button(/开始.*人工验收/).click();
    await state('acceptance', 'waiting_approval', 70_000);
    await expect(approvals.getByText('验收汇总', { exact: true })).toBeVisible();
    await expect(approvals.locator('details[open] article')).toContainText('TC-1');
    await approvals.getByText('最近一次测试执行证据', { exact: true }).click();
    const reviewedRecord = approvals.getByRole('list', { name: '测试用例执行记录' });
    await expect(reviewedRecord).toContainText('TC-1');
    await expect(reviewedRecord.getByText('通过', { exact: true })).toBeVisible();
    await screenshot(page, testInfo, 'retry-acceptance-materials.png');
    await approvals.getByRole('button', { name: '确认完成', exact: true }).click();
    await expect.poll(async () => (await detail()).status).toBe('completed');
    await expect(button('归档任务')).toBeVisible();
    expect((await detail()).stages.map(stage => stage.status)).toEqual(['passed', 'passed', 'passed']);
    await save('审阅材料并人工确认完成', 'completed');
    await screenshot(page, testInfo, 'retry-task-completed.png');
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

async function openDefectDraft(record: Locator) {
  const draft = record.locator('details').filter({ has: record.page().locator('summary', { hasText: /^缺陷草稿$/ }) });
  await expect(draft.locator('summary')).toBeVisible();
  if (await draft.getAttribute('open') === null) await draft.locator('summary').click();
  await expect(draft).toHaveAttribute('open', '');
  return draft;
}

function draftField(draft: Locator, label: string) {
  return draft.locator('dt', { hasText: new RegExp(`^${label}$`) }).locator('..').locator('dd');
}

async function approveTestCommand(page: Page) {
  const review = page.getByLabel('待授权的完整命令');
  await expect(review).toHaveText(command, { timeout: 55_000 });
  await page.getByRole('button', { name: '允许一次', exact: true }).click();
}

async function screenshot(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
}
