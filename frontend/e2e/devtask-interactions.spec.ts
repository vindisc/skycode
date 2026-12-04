import { expect, test } from '@playwright/test';
import type { DevTaskDetail, DevTaskPendingInteraction } from '../src/types/devtask';

const taskId = 'devtask-browser';
const taskPath = `/api/dev-tasks/${taskId}`;
const topic = `/user/queue/devtask/${taskId}`;

test('开发任务能审阅长命令、拒绝并回答 Agent 的提问', async ({ page }) => {
  const task: DevTaskDetail = {
    id: taskId, title: '交互回归夹具', kind: 'requirement', requirement: '验证工作台里的授权和提问。',
    status: 'in_progress', workspaceRoot: '/workspace/fixture', projectId: null,
    projectRegistered: false, permissionMode: 'DEFAULT', maxRepairRounds: 1,
    currentStageKey: 'requirement', version: 0, createdAt: '', updatedAt: '',
    stages: [{ id: 'stage', stageKey: 'requirement', status: 'running', required: true,
      approvalPolicy: 'auto', attemptCount: 1, maxAttempts: 1, repairRound: 0,
      skipReason: null, resultSummary: null }],
  };
  const question = '需要保留哪一种输出？';
  const reviewCommand = `printf '%s' '${'x'.repeat(400)}'\nnode verify.cjs`;
  let pending: DevTaskPendingInteraction[] = [{
    interactionId: 'permission', interactionType: 'permission', status: 'pending',
    prompt: { toolName: 'Bash', inputSummary: 'printf …', reviewCommand },
    options: [{ optionId: 'allow_once', decision: 'allow', scope: 'once' },
      { optionId: 'deny', decision: 'deny', scope: 'once' }],
    operationHash: 'operation', protocolVersion: 3, deliveryGeneration: 1, version: 0, decisionDeadlineAt: 0,
  }];
  const acks: Array<{ taskId: string; interactionId: string; deliveryGeneration: number }> = [];
  const decisions: unknown[] = [];
  let notify = () => {};
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname;
    switch (path) {
      case '/api/dev-tasks': return route.fulfill({ json: { tasks: [task], hasMore: false } });
      case taskPath: return route.fulfill({ json: task });
      case `${taskPath}/events`: return route.fulfill({ json: { events: [], latestSeq: 0 } });
      case `${taskPath}/interactions/pending`: return route.fulfill({ json: pending });
      case `${taskPath}/interactions/permission/decisions`:
        decisions.push(route.request().postDataJSON());
        pending = [{
          interactionId: 'question', interactionType: 'elicitation', status: 'pending',
          prompt: { question, options: [{ value: 'concise', label: '简洁输出' }] }, options: [],
          operationHash: '', protocolVersion: 0, deliveryGeneration: 2, version: 1, decisionDeadlineAt: 0,
        }];
        await route.fulfill({ json: { status: 'DENIED' } });
        return notify();
      case `${taskPath}/interactions/question/decisions`:
        decisions.push(route.request().postDataJSON());
        pending = [];
        return route.fulfill({ json: { status: 'ANSWERED' } });
      case '/api/sessions': return route.fulfill({ json: { sessions: [], hasMore: false } });
      case '/api/config': return route.fulfill({ json: { defaultModel: 'fixture' } });
      default: return route.fulfill({ json: [] });
    }
  });
  await page.route('**/ws/info**', route => route.fulfill({ json: {
    websocket: true, cookie_needed: false, origins: ['*:*'], entropy: 123456,
  }}));
  await page.routeWebSocket(/\/ws\/[^/]+\/[^/]+\/websocket$/, socket => {
    let subscriptionId: string | undefined;
    const send = (frame: string) => socket.send(`a${JSON.stringify([`${frame}\0`])}`);
    notify = () => {
      if (!subscriptionId) return;
      const body = JSON.stringify({ taskId, type: 'devtask_interaction_updated', ts: Date.now() });
      send(`MESSAGE\nsubscription:${subscriptionId}\nmessage-id:${Date.now()}\ndestination:${topic}\ncontent-type:application/json\n\n${body}`);
    };
    socket.onMessage(message => {
      for (const frame of JSON.parse(String(message)) as string[]) {
        if (frame.startsWith('CONNECT\n')) send('CONNECTED\nversion:1.2\nheart-beat:0,0\n\n');
        if (frame.startsWith('SUBSCRIBE\n') && frame.includes(`destination:${topic}\n`)) {
          subscriptionId = frame.match(/^id:(.+)$/m)?.[1];
        }
        if (frame.startsWith('SEND\n') && frame.includes('destination:/app/interaction-received\n')) {
          const ack = JSON.parse(frame.slice(frame.indexOf('\n\n') + 2).replace(/\0$/, ''));
          acks.push(ack);
          pending = pending.map(item => item.interactionId === ack.interactionId
            ? { ...item, decisionDeadlineAt: Date.now() + 60_000 } : item);
          notify();
        }
      }
    });
    socket.send('o');
  });

  await page.goto('/');
  await page.getByRole('button', { name: '开发任务', exact: true }).click();
  await page.getByRole('button', { name: /交互回归夹具/ }).click();
  await expect(page.getByLabel('待授权的完整命令')).toContainText('node verify.cjs');
  await page.getByRole('button', { name: '拒绝', exact: true }).click();
  await page.getByRole('button', { name: '回答提问' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(question)).toBeVisible();
  await dialog.getByText('简洁输出').click();
  await dialog.getByRole('button', { name: '确认', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: '回答提问' })).toHaveCount(0);
  expect(acks).toEqual([
    { taskId, interactionId: 'permission', deliveryGeneration: 1 },
    { taskId, interactionId: 'question', deliveryGeneration: 2 },
  ]);
  expect(decisions).toEqual([
    { expectedVersion: 0, decision: 'deny', optionId: 'deny', operationHash: 'operation', deliveryGeneration: 1 },
    { expectedVersion: 1, decision: 'answer', response: 'concise', deliveryGeneration: 2 },
  ]);
});
