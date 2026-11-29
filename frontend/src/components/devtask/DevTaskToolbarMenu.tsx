/**
 * DevTask 顶栏紧凑工具菜单：MCP / 记忆 / Skill / 设置（复用全局 dialogStore，
 * 不复制第二套对话框）。外点关闭、Esc 关闭、中文无障碍名称。
 */
import { useEffect, useRef, useState } from 'react';
import { Brain, Cable, MoreVertical, Puzzle, Settings } from 'lucide-react';
import { useDialogStore } from '../../store/dialogStore';

const MENU_ITEMS = [
  { key: 'mcp', label: 'MCP 管理', icon: Cable, dialog: 'mcp' },
  { key: 'memory', label: '记忆', icon: Brain, dialog: 'memory' },
  { key: 'skills', label: 'Skill 管理', icon: Puzzle, dialog: 'skills' },
  { key: 'settings', label: '设置', icon: Settings, dialog: 'settings' },
] as const;

export function DevTaskToolbarMenu() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const openDialog = useDialogStore(s => s.openDialog);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="更多工具"
        title="更多工具（MCP / 记忆 / Skill / 设置）"
        className="panel-control flex min-h-9 min-w-9 items-center justify-center rounded-sm text-t2"
      >
        <MoreVertical size={16} aria-hidden />
      </button>
      {open && (
        <div role="menu" aria-label="工具菜单"
             className="absolute right-0 top-full z-40 mt-1 w-44 rounded-md border border-[var(--v2-border-hairline)] bg-surfacev2 p-1 shadow-e3">
          {MENU_ITEMS.map(({ key, label, icon: Icon, dialog }) => (
            <button
              key={key}
              type="button"
              role="menuitem"
              onClick={() => { setOpen(false); openDialog(dialog); }}
              className="panel-control flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-13 text-t2"
            >
              <Icon size={14} aria-hidden />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
