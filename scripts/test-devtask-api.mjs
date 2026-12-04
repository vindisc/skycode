import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

const args = process.argv.slice(2);
const jsonOutput = args.includes('--json');
const baseUrl = args.find(arg => arg !== '--json') ?? 'http://127.0.0.1:8080';
const endpoint = new URL('/api/dev-tasks', baseUrl);
const token = process.env.SKYCODE_TEST_BEARER_TOKEN;
const startedAt = new Date().toISOString();
const taskTitle = `接口回归 · ${randomUUID()}`;
const requirement = '验证开发任务接口状态与时间线。';
let taskId;
let path;
let created;
let detail;
let latestSeq;
let archived = false;
let cleanup = 'not_needed';

class ExecutionBlocked extends Error {}

const scenarios = [
  {
    id: 'task-create',
    rule: '新建任务从草稿开始，初始化六个有序阶段。',
    async run({ request, check }) {
      created = await request('POST', '', 201, { title: taskTitle, requirement, permissionMode: 'DEFAULT' });
      check('返回任务 ID', true, typeof created.id === 'string' && created.id.length > 0);
      taskId = created.id;
      path = `/${encodeURIComponent(taskId)}`;
      check('新建状态', 'draft', created.status);
      check('阶段顺序', ['requirement', 'design', 'implementation', 'test_plan', 'test_execution', 'acceptance'],
        created.stages?.map(stage => stage.stageKey));
    },
  },
  {
    id: 'workspace-required',
    rule: '未关联工作区的任务无法进入执行。',
    async run({ request, check }) {
      const blocked = await request('POST', `${path}/start`, 409);
      check('缺少工作区的业务错误', 'DEVTASK_WORKSPACE_REQUIRED', blocked.error?.code);
      const unchanged = await request('GET', path, 200);
      check('拒绝后仍是草稿', 'draft', unchanged.status);
      check('拒绝后所有阶段仍待执行', true,
        Array.isArray(unchanged.stages) && unchanged.stages.length === 6
          && unchanged.stages.every(stage => stage.status === 'pending'));
    },
  },
  {
    id: 'stale-update',
    rule: '过期版本的修改被拒绝，且不会覆盖已保存标题或产生额外修改事件。',
    async run({ request, check }) {
      const newTitle = `${taskTitle} · 已更新`;
      const renamed = await request('PATCH', path, 200, { version: created.version, title: newTitle });
      check('成功修改递增版本号', true, renamed.version > created.version);
      const conflict = await request('PATCH', path, 409, { version: created.version, title: '过期写入' });
      check('并发写入的业务错误', 'DEVTASK_VERSION_CONFLICT', conflict.error?.code);
      detail = await request('GET', path, 200);
      check('保留已保存的标题', newTitle, detail.title);
      check('保留原需求', requirement, detail.requirement);
      check('拒绝后版本未变化', renamed.version, detail.version);
      const { events } = await request('GET', `${path}/events`, 200);
      check('只产生一条修改事件', 1, events?.filter(event => event.type === 'task_updated').length);
    },
  },
  {
    id: 'timeline-cursor',
    rule: '按游标续读时间线时，事件连续有序，发言内容完整。',
    async run({ request, check }) {
      const { events: firstPage } = await request('GET', `${path}/events?limit=1`, 200);
      check('首页只返回一条事件', 1, firstPage?.length);
      check('首页事件为任务创建', 'task_created', firstPage[0].type);
      const content = '回归用例补充内容';
      const message = await request('POST', `${path}/messages`, 200, { content });
      const { events, latestSeq: cursor } = await request('GET', `${path}/events?afterSeq=${firstPage[0].seq}`, 200);
      check('续读事件类型', ['task_updated', 'user_message'], events?.map(event => event.type));
      check('续读事件序号', [firstPage[0].seq + 1, firstPage[0].seq + 2], events.map(event => event.seq));
      check('发言内容', content, events[1].payload?.content);
      check('发言返回有效序号', true, Number.isInteger(message.seq) && message.seq > 0);
      check('最新游标对应发言', message.seq, cursor);
      latestSeq = cursor;
      for (const [label, resource] of [['草稿交付物数量', 'artifacts'], ['草稿审批数量', 'approvals']]) {
        const entries = await request('GET', `${path}/${resource}`, 200);
        check(label, 0, Array.isArray(entries) ? entries.length : null);
      }
    },
  },
  {
    id: 'task-archive',
    rule: '归档后任务退出活动列表，时间线保留归档事件。',
    async run({ request, check }) {
      const before = await request('GET', '?limit=100', 200);
      check('归档前任务可见', true, before.tasks?.some(task => task.id === taskId));
      await request('DELETE', `${path}?version=${detail.version}`, 200);
      archived = true;
      const { events } = await request('GET', `${path}/events?afterSeq=${latestSeq}`, 200);
      check('归档事件可回看', ['task_archived'], events?.map(event => event.type));
      const after = await request('GET', '?limit=100', 200);
      check('归档后任务不可见', false, after.tasks?.some(task => task.id === taskId));
    },
  },
];

function context(result) {
  function check(label, expected, actual) {
    result.checks.push({ label, expected: expected ?? null, actual: actual ?? null });
    assert.deepEqual(actual, expected, label);
  }

  async function request(method, path, expected, body) {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const call = { method, path: `${endpoint.pathname}${path}`, expectedStatus: expected, actualStatus: null };
    result.requests.push(call);
    const started = performance.now();
    let response;
    try {
      response = await fetch(`${endpoint.href}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      const reason = error.name === 'TimeoutError' ? '接口请求超时' : '无法连接到被测服务';
      throw new ExecutionBlocked(reason);
    } finally {
      call.elapsedMs = Math.round(performance.now() - started);
    }
    call.actualStatus = response.status;
    if (response.status >= 500 || [401, 403].includes(response.status)) {
      await response.body?.cancel();
      throw new ExecutionBlocked(`服务返回 HTTP ${response.status}`);
    }
    try {
      check(`${method} ${path || '/'} 的 HTTP 状态`, expected, response.status);
    } catch (error) {
      await response.body?.cancel();
      throw error;
    }
    try {
      return await response.json();
    } catch (error) {
      if (error instanceof SyntaxError) assert.fail('接口应返回有效 JSON');
      throw new ExecutionBlocked('接口响应未完整读取');
    }
  }

  return { check, request };
}

const cases = scenarios.map(({ id, rule }) => ({ id, rule, status: 'not_run', requests: [], checks: [] }));
let verdict = 'passed';
let defectDraft = null;
for (const [index, scenario] of scenarios.entries()) {
  const result = cases[index];
  try {
    await scenario.run(context(result));
    result.status = 'passed';
  } catch (error) {
    result.status = error instanceof assert.AssertionError ? 'failed' : 'blocked';
    result.reason = error instanceof ExecutionBlocked || error instanceof assert.AssertionError
      ? error.message : '回归脚本无法完成该场景';
    verdict = result.status;
    if (verdict === 'failed') {
      defectDraft = {
        title: `开发任务 API 验收失败 · ${result.rule}`,
        caseId: result.id,
        reproduce: ['node', 'scripts/test-devtask-api.mjs', '--json', endpoint.origin],
        lastCheck: result.checks.at(-1) ?? null,
        detail: result.reason,
      };
    }
    break;
  }
}

if (taskId) {
  cleanup = archived ? 'archived' : 'failed';
  if (!archived) {
    try {
      await context({ requests: [], checks: [] }).request('DELETE', `/${encodeURIComponent(taskId)}`, 200);
      cleanup = 'archived';
    } catch (error) {
      if (verdict === 'passed') verdict = 'blocked';
      console.error(`测试任务 ${taskId} 归档失败，请检查测试环境。`);
    }
  }
}

const result = {
  schemaVersion: 1,
  suite: 'skycode-devtask-api',
  target: endpoint.origin,
  startedAt,
  finishedAt: new Date().toISOString(),
  verdict,
  taskId: taskId ?? null,
  cleanup,
  cases,
  defectDraft,
};
if (jsonOutput) {
  console.log(JSON.stringify(result, null, 2));
} else if (verdict === 'passed') {
  console.log('开发任务 API 回归通过（未调用模型）。');
} else {
  const issue = cases.find(item => item.status === verdict);
  if (issue) console.error(`${issue.id}：${issue.reason}`);
}
if (verdict !== 'passed') process.exitCode = 1;
