/**
 * devtask 组件引用的 CSS 变量必须真实存在于 globals.css。
 * <p>
 * 背景：2026-11-29 审计发现 DevTaskWorkflowMap 引用了从未定义的 --v2-status-*，
 * SVG fill/stroke 是继承型属性，未定义引用按继承回退 → 状态色层整体静默失效，
 * jsdom 不渲染 CSS 所以普通组件测试抓不到。本守护扫描 devtask 目录全部源码中
 * var(--v2-*) 引用，逐一对照 globals.css 的 --v2-* 声明与 tailwind.config.ts 的主题键。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src', 'styles', 'globals.css'), 'utf8');
const definedVars = new Set([...css.matchAll(/--v2-[a-z0-9-]+/g)].map(m => m[0]));

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...collectFiles(full));
    else if (/\.(tsx?|ts)$/.test(name)) out.push(full);
  }
  return out;
}

const devtaskDir = join(process.cwd(), 'src', 'components', 'devtask');
const sources = collectFiles(devtaskDir);

describe('devtask 引用的 CSS 变量都有定义', () => {
  it('devtask 目录下所有 var(--v2-*) 引用在 globals.css 中存在', () => {
    const missing: { file: string; variable: string }[] = [];
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/var\((--v2-[a-z0-9-]+)/g)) {
        if (!definedVars.has(match[1])) {
          missing.push({ file: file.split(/[\\/]/).pop() ?? file, variable: match[1] });
        }
      }
    }
    expect(missing, `未定义的 CSS 变量引用（填充/描边是继承型属性，未定义会静默回落）：\n` +
      missing.map(m => `  ${m.file}: ${m.variable}`).join('\n')).toEqual([]);
  });
});
