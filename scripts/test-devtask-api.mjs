import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const baseUrl = process.argv[2] ?? 'http://127.0.0.1:8080';
const endpoint = new URL('/api/dev-tasks', baseUrl).href;
const token = process.env.SKYCODE_TEST_BEARER_TOKEN;

async function request(method, path, expectedStatus, body) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${endpoint}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, expectedStatus, `${method} ${path || '/'} HTTP 状态`);
  return response.json();
}

let taskId;
let archived = false;
try {
  const title = `接口回归 · ${randomUUID()}`;
  const requirement = '验证开发任务接口状态与时间线。';
  const created = await request('POST', '', 201, { title, requirement, permissionMode: 'DEFAULT' });
  taskId = created.id;
  assert.ok(taskId, '新任务应返回 ID');
  const path = `/${encodeURIComponent(taskId)}`;
  assert.equal(created.status, 'draft');
  assert.deepEqual(created.stages.map(stage => stage.stageKey), [
    'requirement', 'design', 'implementation', 'test_plan', 'test_execution', 'acceptance',
  ]);

  const blocked = await request('POST', `${path}/start`, 409);
  assert.equal(blocked.error?.code, 'DEVTASK_WORKSPACE_REQUIRED');
  const renamed = await request('PATCH', path, 200, { version: created.version, title: `${title} · 已更新` });
  const conflict = await request('PATCH', path, 409, { version: created.version, title: '过期写入' });
  assert.equal(conflict.error?.code, 'DEVTASK_VERSION_CONFLICT');
  const detail = await request('GET', path, 200);
  assert.equal(detail.title, `${title} · 已更新`);
  assert.equal(detail.requirement, requirement);
  assert.equal(detail.version, renamed.version);

  const { events: firstPage } = await request('GET', `${path}/events?limit=1`, 200);
  assert.equal(firstPage.length, 1);
  assert.equal(firstPage[0].type, 'task_created');
  const content = '回归用例补充内容';
  const message = await request('POST', `${path}/messages`, 200, { content });
  const { events, latestSeq } = await request('GET', `${path}/events?afterSeq=${firstPage[0].seq}`, 200);
  assert.deepEqual(events.map(event => event.type), ['task_updated', 'user_message']);
  assert.deepEqual(events.map(event => event.seq), [firstPage[0].seq + 1, firstPage[0].seq + 2]);
  assert.equal(events[1].payload.content, content);
  assert.equal(latestSeq, message.seq);
  assert.deepEqual(await request('GET', `${path}/artifacts`, 200), []);
  assert.deepEqual(await request('GET', `${path}/approvals`, 200), []);
  const beforeArchive = await request('GET', '?limit=100', 200);
  assert.ok(beforeArchive.tasks.some(task => task.id === taskId), '新建任务应出现在任务列表');

  await request('DELETE', `${path}?version=${detail.version}`, 200);
  archived = true;
  const { events: archiveEvents } = await request('GET', `${path}/events?afterSeq=${latestSeq}`, 200);
  assert.deepEqual(archiveEvents.map(event => event.type), ['task_archived']);
  const afterArchive = await request('GET', '?limit=100', 200);
  assert.ok(!afterArchive.tasks.some(task => task.id === taskId), '已归档的任务应退出任务列表');
  console.log('开发任务 API 回归通过（未调用模型）。');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (taskId && !archived) {
    try {
      await request('DELETE', `/${encodeURIComponent(taskId)}`, 200);
    } catch (error) {
      console.error(`测试任务 ${taskId} 归档失败`, error);
      process.exitCode = 1;
    }
  }
}
