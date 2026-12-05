import { expect, test, type Page, type TestInfo } from '@playwright/test';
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

test('真实工作台保留失败证据，并以同一用例重试通过', async ({ page, request }, testInfo) => {
  test.setTimeout(240_000);
  const base = new URL(liveUrl!);
  expect(['127.0.0.1', 'localhost', '[::1]']).toContain(base.hostname);
  const fixture = await mkdtemp(join(workspace!, 'skycode-ui-retry-'));
  const dockerFixture = posix.join(containerRoot, basename(fixture));
  const title = `异常回归 · 测试失败后重试 · ${basename(fixture)}`;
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
    await button('新建任务').click();
    const dialog = page.getByRole('dialog', { name: '新建开发任务' });
    await dialog.getByRole('radio', { name: '缺陷', exact: true }).check();
    await dialog.getByPlaceholder('例：修复登录 60 秒超时问题').fill(title);
    await dialog.getByPlaceholder('现象、期望、背景；越具体越好').fill(
      '这是只读测试岗位验收，不在本任务内修改任何文件。目标：观察外部维护人员修复前后的测试结果。' +
      '数量必须是正整数，0、负数和小数须抛出 RangeError，正常价格不变。' +
      '测试方案只包含一个用例 TC-1，结构化 testCases 的 command 必须是 node --test price.test.cjs，expectedExitCode 为 0。' +
      '测试执行只运行这条严格相同的 Bash 命令，不拼接、不执行额外命令。' +
      '首轮若失败，必须记录实际失败并结束，由测试员在两个阶段之间单独修复合成夹具。'
    );
    await dialog.getByPlaceholder('/app/workspace/your-project').fill(dockerFixture);
    const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dev-tasks'
      && response.request().method() === 'POST', { timeout: 15_000 });
    await dialog.getByRole('button', { name: '创建任务' }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    taskId = ((await response.json()) as DevTaskDetail).id;
    await save('页面新建任务', taskId);

    // 验证的入口是测试阶段。在页面跳过研发阶段并保留审计理由。
    for (const [key, label] of [
      ['requirement', '需求分析'], ['design', '技术方案'], ['implementation', '编码实现'],
    ] as const) {
      await button(new RegExp(`^${label}[，, ]`)).last().click();
      const confirmation = page.waitForEvent('dialog');
      const click = button('跳过').click();
      await (await confirmation).accept('隔离回归夹具已准备，直接验证测试计划和复测。');
      await click;
      await state(key, 'skipped');
      await save('页面跳过前置阶段', label);
    }

    await button(/开始.*测试方案/).click();
    await state('test_plan', 'waiting_approval');
    const plan = (await artifacts()).find(artifact => artifact.artifactType === 'test_plan_structured');
    expect(plan?.content).toBeTruthy();
    expect(JSON.parse(plan!.content!).testCases).toEqual([
      expect.objectContaining({ id: 'TC-1', command, expectedExitCode: 0 }),
    ]);
    await button('确认方案并开始测试').click();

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

    await writeFile(sourcePath, repaired);
    expect(independentTest().status).toBe(0);
    await button('重试').click();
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
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

async function approveTestCommand(page: Page) {
  const review = page.getByLabel('待授权的完整命令');
  await expect(review).toHaveText(command, { timeout: 55_000 });
  await page.getByRole('button', { name: '允许一次', exact: true }).click();
}

async function screenshot(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
}
