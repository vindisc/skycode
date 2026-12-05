import { useId, useState } from 'react';
import { Copy } from 'lucide-react';

export interface DevTaskDefectDraftData {
  taskId: string;
  taskTitle: string;
  caseId: string;
  rule: string;
  command?: string;
  expectedExitCode: number;
  exitCode: number;
  attempt: number;
  artifactId: string;
  artifactTitle: string;
  retest?: {
    attempt: number;
    status: 'passed' | 'failed' | 'blocked' | 'not_run';
    exitCode?: number;
  };
}

const RETEST_STATUS = {
  passed: '通过',
  failed: '失败',
  blocked: '受阻',
  not_run: '未执行',
};

const COMMAND_NOTICE = '记录命令可能已脱敏或截断。运行前请与已确认的测试方案核对，并在该任务工作区执行。';
const MISSING_COMMAND_NOTICE = '本次证据未保留命令。请打开测试方案，在该任务工作区执行其中对应的用例。';

function markdownText(value: string) {
  return value.replace(/\s+/g, ' ').trim()
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_[\]~|]/g, '\\$&');
}

function commandBlock(command: string) {
  // 记录中的 shell 字符应原样保留，围栏必须长于命令中的波浪号序列。
  const fenceLength = (command.match(/~+/g) ?? []).reduce((length, run) => Math.max(length, run.length + 1), 3);
  const fence = '~'.repeat(fenceLength);
  return `${fence}\n${command}\n${fence}`;
}

export function DevTaskDefectDraft({ draft }: { draft: DevTaskDefectDraftData }) {
  const manualCopyId = useId();
  const [copyFeedback, setCopyFeedback] = useState<{ text: string; copied: boolean }>();
  const title = `${draft.taskTitle} · ${draft.caseId} 执行失败`;
  const expected = `预期退出码 ${draft.expectedExitCode}。`;
  const actual = `第 ${draft.attempt} 次执行记录的实际退出码为 ${draft.exitCode}。`;
  const evidence = [
    ['任务', `${draft.taskTitle}（${draft.taskId}）`],
    ['用例', draft.caseId],
    ['执行轮次', `第 ${draft.attempt} 次`],
    ['证据', `${draft.artifactTitle}（${draft.artifactId}）`],
  ];
  const retest = draft.retest
    ? `第 ${draft.retest.attempt} 次复测${RETEST_STATUS[draft.retest.status]}${draft.retest.exitCode === undefined ? '' : `，实际退出码 ${draft.retest.exitCode}`}。`
    : '暂无后续复测记录。';
  const reproduction = draft.command ? COMMAND_NOTICE : MISSING_COMMAND_NOTICE;
  const markdown = [
    `# ${markdownText(title)}`,
    `## 复现步骤\n\n1. ${reproduction}\n2. 核对命令的实际退出码。${draft.command ? `\n\n${commandBlock(draft.command)}` : ''}`,
    `## 预期结果\n\n${markdownText(draft.rule)}\n\n${expected}`,
    `## 实际结果\n\n${actual}`,
    `## 执行证据\n\n${evidence.map(([label, value]) => `- ${label}：${markdownText(value)}`).join('\n')}`,
    `## 复测情况\n\n${retest}`,
  ].join('\n\n');
  const copied = copyFeedback?.text === markdown ? copyFeedback.copied : undefined;

  async function copyMarkdown() {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopyFeedback({ text: markdown, copied: true });
    } catch {
      setCopyFeedback({ text: markdown, copied: false });
    }
  }

  return (
    <details className="rounded-sm border border-[var(--v2-border-hairline)] bg-surface2">
      <summary className="panel-control min-h-10 cursor-pointer px-3 py-2.5 font-medium text-t1">缺陷草稿</summary>
      <div className="min-w-0 space-y-3 border-t border-[var(--v2-border-hairline)] p-3 text-t2">
        <p className="break-words text-13 font-medium text-t1">{title}</p>
        <dl className="space-y-2.5 break-words">
          <div>
            <dt className="font-medium text-t1">复现步骤</dt>
            <dd>
              <ol className="list-decimal space-y-1 pl-4">
                <li>{reproduction}</li>
                <li>核对命令的实际退出码。</li>
              </ol>
              {draft.command && (
                <pre className="mt-1.5 whitespace-pre-wrap break-words rounded-sm bg-sunken2 px-2 py-1.5 font-mono">{draft.command}</pre>
              )}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-t1">预期结果</dt>
            <dd><p className="whitespace-pre-wrap">{draft.rule}</p><p>{expected}</p></dd>
          </div>
          <div>
            <dt className="font-medium text-t1">实际结果</dt>
            <dd>{actual}</dd>
          </div>
          <div>
            <dt className="font-medium text-t1">执行证据</dt>
            <dd>
              <ul>
                {evidence.map(([label, value]) => <li key={label}>{label}：{value}</li>)}
              </ul>
            </dd>
          </div>
          <div>
            <dt className="font-medium text-t1">复测情况</dt>
            <dd>{retest}</dd>
          </div>
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void copyMarkdown()}
                  className="panel-control flex min-h-10 items-center gap-1.5 rounded-sm bg-sunken2 px-3 font-medium text-t1">
            <Copy size={14} aria-hidden />复制 Markdown
          </button>
          <span role="status">
            {copied === true ? '已复制缺陷草稿。' : copied === false ? '复制失败，请手动复制下方草稿。' : ''}
          </span>
        </div>
        {copied === false && (
          <div>
            <label htmlFor={manualCopyId}>缺陷草稿 Markdown</label>
            <textarea id={manualCopyId} readOnly rows={6} value={markdown}
                      onFocus={event => event.currentTarget.select()}
                      className="mt-1 w-full resize-y rounded-sm border border-[var(--v2-border-hairline)] bg-sunken2 p-2 font-mono text-t1" />
          </div>
        )}
      </div>
    </details>
  );
}
