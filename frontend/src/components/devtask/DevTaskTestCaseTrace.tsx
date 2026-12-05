import { useMemo } from 'react';
import { useDevTaskStore } from '../../store/devTaskStore';
import type { DevTaskArtifactView } from '../../types/devtask';
import { DevTaskDefectDraft, type DevTaskDefectDraftData } from './DevTaskDefectDraft';

const CASE_STATUS = {
  passed: { label: '通过', className: 'bg-oksoft text-ok' },
  failed: { label: '失败', className: 'bg-errsoft text-errstrong dark:text-err' },
  blocked: { label: '受阻', className: 'bg-warnsoft text-warnstrong dark:text-warn' },
  not_run: { label: '未执行', className: 'bg-sunken2 text-t3' },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function displayExitCode(value: unknown): string {
  return typeof value === 'number' && Number.isInteger(value) ? String(value) : '—';
}

function recordedExitCode(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255
    ? value : undefined;
}

function parseTrace(value: string) {
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isRecord(decoded) || decoded.schemaVersion !== 1 || !Array.isArray(decoded.cases)) return null;
  if (typeof decoded.attempt !== 'number' || !Number.isSafeInteger(decoded.attempt) || decoded.attempt < 1) return null;
  const cases = decoded.cases.filter(isRecord);
  if (cases.length !== decoded.cases.length) return null;
  return { attempt: decoded.attempt, cases };
}

function latestRetest(history: NonNullable<ReturnType<typeof parseTrace>>[],
                      original: Record<string, unknown>): DevTaskDefectDraftData['retest'] {
  for (const trace of history) {
    const item = trace.cases.find(candidate => candidate.id === original.id && candidate.rule === original.rule
      && candidate.expectedExitCode === original.expectedExitCode
      && (!candidate.command || !original.command || candidate.command === original.command));
    if (!item) continue;
    const exitCode = recordedExitCode(item.exitCode);
    if (item.status === 'blocked' || item.status === 'not_run') return { attempt: trace.attempt, status: item.status };
    if (!item.command || item.command !== original.command || exitCode === undefined) continue;
    if (item.status === 'passed' && exitCode === original.expectedExitCode) {
      return { attempt: trace.attempt, status: 'passed', exitCode };
    }
    if (item.status === 'failed' && exitCode !== original.expectedExitCode) {
      return { attempt: trace.attempt, status: 'failed', exitCode };
    }
  }
  return undefined;
}

export function DevTaskTestCaseTrace({ artifact }: { artifact: DevTaskArtifactView }) {
  const value = artifact.content ?? '';
  const task = useDevTaskStore(state => state.detail);
  const artifacts = useDevTaskStore(state => state.artifacts);
  const trace = useMemo(() => parseTrace(value), [value]);
  const history = useMemo(() => {
    if (!trace || !artifact.stageId || !trace.cases.some(item => item.status === 'failed')) return [];
    return artifacts.flatMap(candidate => {
      if (candidate.stageId !== artifact.stageId || candidate.artifactType !== 'test_case_trace'
          || candidate.id === artifact.id || !candidate.content) return [];
      const later = parseTrace(candidate.content);
      return later && later.attempt > trace.attempt ? [later] : [];
    }).sort((first, second) => second.attempt - first.attempt);
  }, [artifact.stageId, artifact.id, artifacts, trace]);
  if (trace === null) {
    return (
      <div className="space-y-2">
        <p className="text-t3">这份记录无法按用例显示，原始记录如下。</p>
        <pre className="max-w-full whitespace-pre-wrap break-words">{value}</pre>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-t3">第 <span className="tabular-nums">{trace.attempt}</span> 次测试执行</p>
      {trace.cases.length === 0 ? (
        <p className="text-t3">本次没有用例记录。</p>
      ) : (
        <ul aria-label="测试用例执行记录" className="divide-y divide-[var(--v2-border-hairline)]">
          {trace.cases.map((testCase, index) => {
            const id = stringValue(testCase.id);
            const rule = stringValue(testCase.rule);
            const command = stringValue(testCase.command);
            const detail = stringValue(testCase.detail);
            const status = typeof testCase.status === 'string' && Object.hasOwn(CASE_STATUS, testCase.status)
              ? CASE_STATUS[testCase.status as keyof typeof CASE_STATUS]
              : { label: '状态未知', className: 'bg-sunken2 text-t3' };
            const expectedExitCode = recordedExitCode(testCase.expectedExitCode);
            const exitCode = recordedExitCode(testCase.exitCode);
            const draft = task && id && rule && testCase.status === 'failed'
              && expectedExitCode !== undefined && exitCode !== undefined && expectedExitCode !== exitCode
              ? {
                taskId: task.id, taskTitle: task.title, caseId: id, rule, command, expectedExitCode, exitCode,
                attempt: trace.attempt, artifactId: artifact.id, artifactTitle: artifact.title,
                retest: latestRetest(history, testCase),
              } : null;
            return (
              <li key={`${id ?? ''}-${index}`} className="min-w-0 space-y-2 py-2.5">
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <div className="min-w-0 break-words">
                    {id && <p className="font-mono text-t3">{id}</p>}
                    {rule && <p className="text-pretty text-13 font-medium text-t1">{rule}</p>}
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${status.className}`}>{status.label}</span>
                </div>
                {command && (
                  <div className="min-w-0">
                    <p className="text-t3">命令</p>
                    <pre className="mt-1 max-w-full whitespace-pre-wrap break-words rounded-sm bg-surface2 px-2 py-1.5 font-mono text-t2">{command}</pre>
                  </div>
                )}
                <dl className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
                  <div className="flex gap-1.5"><dt className="text-t3">预期退出码</dt><dd>{displayExitCode(testCase.expectedExitCode)}</dd></div>
                  <div className="flex gap-1.5"><dt className="text-t3">实际退出码</dt><dd>{displayExitCode(testCase.exitCode)}</dd></div>
                </dl>
                {detail && <p className="whitespace-pre-wrap break-words text-t2">{detail}</p>}
                {draft && <DevTaskDefectDraft draft={draft} />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
