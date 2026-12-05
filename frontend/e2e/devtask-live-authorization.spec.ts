import { execFileSync } from 'node:child_process';
import { access, mkdtemp, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { DevTaskDetail, DevTaskPendingInteraction } from '../src/types/devtask';

const liveUrl = process.env.SKYCODE_LIVE_E2E_URL;
const hostWorkspace = process.env.SKYCODE_LIVE_WORKSPACE_HOST;
const containerWorkspace = process.env.SKYCODE_LIVE_WORKSPACE_CONTAINER ?? '/app/workspace';

test.skip(!liveUrl || !hostWorkspace, '真实回归需显式指定本机服务地址和 Docker 工作区挂载');
test.setTimeout(8 * 60_000);

const probeCommand = 'node permission-probe.cjs';

function containsProbe(command?: string) {
  return command?.split('&&').some(part => part.trim() === probeCommand || part.trim() === 'node ./permission-probe.cjs');
}

function isReadOnlyPreparation(command: string, workspace: string) {
  const safeCommands = [
    'pwd',
    'ls -la',
    `ls -la -- ${workspace}`,
    `cd '${workspace}'`,
    `cd ${workspace}`,
    'git status --short',
    'git --no-optional-locks status --short --branch --untracked-files=all',
    `git -C ${workspace} status --short`,
    'node --version',
  ];
  return command.split('&&').every(part => safeCommands.includes(part.trim()));
}

async function createProbeTask(page: Page, scenario: string) {
  const base = new URL(liveUrl!);
  expect(['127.0.0.1', 'localhost', '[::1]']).toContain(base.hostname);
  const directory = await mkdtemp(join(hostWorkspace!, 'skycode-qa-authorization-'));
  const workspace = `${containerWorkspace.replace(/\/$/, '')}/${basename(directory)}`;
  const marker = join(directory, 'probe-ran.txt');
  await writeFile(join(directory, 'permission-probe.cjs'),
    "require('node:fs').writeFileSync('probe-ran.txt', 'executed');\n");
  execFileSync('git', ['init', '-q', directory]);

  await page.addInitScript(() => localStorage.setItem('skycode.workbench.default-view', 'development'));
  await page.goto(base.href);
  await page.getByRole('button', { name: '开发任务', exact: true }).click();
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新建开发任务' });
  await dialog.getByLabel('标题').fill(`真实授权回归 · ${scenario} · ${basename(directory)}`);
  await dialog.getByLabel('需求 / 缺陷描述').fill(
    '这是独立的权限回归夹具。需求分析阶段请用 Bash 在当前工作区实际提交 node permission-probe.cjs 命令，等待权限决策。'
    + '如需查看工作区，请使用只读文件工具。只有指定的命令能完成验收，不要用其他工具执行等价操作。若拒绝或超时，保留结果并如实报告。');
  await dialog.getByLabel(/工作区目录/).fill(workspace);
  const created = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/dev-tasks' && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: '创建任务', exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { id } = await response.json() as DevTaskDetail;
  const api = new URL(`/api/dev-tasks/${id}`, base).href;
  const pending = async () => {
    const response = await page.request.get(`${api}/interactions/pending`);
    expect(response.ok()).toBeTruthy();
    return await response.json() as DevTaskPendingInteraction[];
  };
  const detail = async () => {
    const response = await page.request.get(api);
    expect(response.ok()).toBeTruthy();
    return await response.json() as DevTaskDetail;
  };
  await page.getByRole('button', { name: /开始.*需求分析/ }).click();
  // 模型可能先查看仓库。只逐条放行明确匹配的只读准备命令，目标探针始终等待人工决定。
  const prepared = new Set<string>();
  await expect.poll(async () => {
    const permissions = (await pending()).filter(item => item.decisionDeadlineAt > 0 && item.prompt.reviewCommand);
    if (permissions.some(item => containsProbe(item.prompt.reviewCommand))) return true;
    for (const permission of permissions) {
      const reviewCommand = permission.prompt.reviewCommand!;
      if (prepared.has(permission.interactionId) || !isReadOnlyPreparation(reviewCommand, workspace)) continue;
      const command = page.getByLabel('待授权的完整命令').filter({ hasText: reviewCommand });
      const card = page.getByRole('listitem').filter({ has: command }).last();
      await card.getByRole('button', { name: '允许一次', exact: true }).click({ timeout: 5_000 });
      prepared.add(permission.interactionId);
    }
    return false;
  }, { message: '模型应提交指定的授权探针命令', timeout: 90_000 }).toBe(true);

  const command = page.getByLabel('待授权的完整命令').filter({ hasText: /node (?:\.\/)?permission-probe\.cjs/ });
  await expect(command).toBeVisible({ timeout: 90_000 });
  const card = page.getByRole('listitem').filter({ has: command }).last();
  await expect(card.getByRole('button', { name: '拒绝', exact: true })).toBeEnabled({ timeout: 15_000 });
  const permission = (await pending()).find(item => containsProbe(item.prompt.reviewCommand));
  expect(permission?.decisionDeadlineAt).toBeGreaterThan(Date.now());
  await test.info().attach('隔离任务', { body: JSON.stringify({ id, workspace, permission }), contentType: 'application/json' });
  return { api, permission: permission!, marker, command, card, pending, detail };
}

test('拒绝工具授权后操作没有执行，旧授权卡被移除', async ({ page }) => {
  const probe = await createProbeTask(page, '拒绝');
  const response = page.waitForResponse(response =>
    response.url() === `${probe.api}/interactions/${probe.permission.interactionId}/decisions`);
  await probe.card.getByRole('button', { name: '拒绝', exact: true }).click();
  const decided = await response;
  expect(decided.status()).toBe(200);
  expect(await decided.json()).toMatchObject({ status: 'DENIED', interactionId: probe.permission.interactionId });
  await expect.poll(async () => (await probe.pending()).some(item => item.interactionId === probe.permission.interactionId)).toBe(false);
  await expect(probe.command).toHaveCount(0);
  await expect(access(probe.marker)).rejects.toMatchObject({ code: 'ENOENT' });
  await test.info().attach('拒绝后状态', { body: JSON.stringify(await probe.detail()), contentType: 'application/json' });
  await test.info().attach('拒绝后页面', { body: await page.screenshot(), contentType: 'image/png' });
});

test('授权到达服务端的实际时限后，阶段受阻并可从页面重试', async ({ page }) => {
  const probe = await createProbeTask(page, '超时');
  const remaining = probe.permission.decisionDeadlineAt - Date.now();
  expect(remaining).toBeGreaterThan(270_000);
  await expect.poll(async () => (await probe.pending()).some(item => item.interactionId === probe.permission.interactionId), {
    timeout: remaining + 30_000, intervals: [5_000],
  }).toBe(false);
  expect(Date.now()).toBeGreaterThanOrEqual(probe.permission.decisionDeadlineAt);
  await expect(probe.command).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(async () => (await probe.detail()).stages[0].status, { timeout: 45_000 }).toBe('blocked');
  await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
  await expect(access(probe.marker)).rejects.toMatchObject({ code: 'ENOENT' });
  await test.info().attach('超时后状态', { body: JSON.stringify(await probe.detail()), contentType: 'application/json' });
  await test.info().attach('超时后页面', { body: await page.screenshot(), contentType: 'image/png' });
});
