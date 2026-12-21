import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { BrowserWindow, dialog, session, type IpcMainInvokeEvent } from 'electron';

// B-06 / D-238：对话导出 PDF。服务端 Markdown/JSON 已脱敏；本通道只负责把渲染器传入的
// 离线 HTML 经 webContents.printToPDF 落盘到用户选择的路径。不引入外部网络资源，不回传目录全集。

export const CONVERSATION_EXPORT_PDF_CHANNEL = 'conversation-share:export-pdf';

const CONVERSATION_EXPORT_MAX_HTML_BYTES = 256 * 1024;

export interface ConversationExportPdfInput {
  title: string;
  html: string;
}

export interface ConversationExportPdfResult {
  ok: boolean;
  path?: string;
  code?: string;
  message?: string;
}

/** 业务窗口来源守卫：与 ipc/cx.ts、ipc/publish-pack.ts 同口径。 */
function isTrustedBusinessSender(
  event: IpcMainInvokeEvent,
  host: BrowserWindow | null,
  isBusinessUrl: (url: string) => boolean,
): boolean {
  const senderFrame = event.senderFrame;
  return Boolean(host && !host.isDestroyed() && event.sender === host.webContents
    && senderFrame && senderFrame === event.sender.mainFrame && isBusinessUrl(senderFrame.url)
    && isBusinessUrl(event.sender.getURL()));
}

function failure(code: string, message: string): ConversationExportPdfResult {
  return { ok: false, code, message };
}

export function registerConversationShareIpcHandlers(deps: {
  ipcHandle: <T>(channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>) => void;
  businessWindow: () => BrowserWindow | null;
  isBusinessUrl: (url: string) => boolean;
}): void {
  const { ipcHandle, businessWindow, isBusinessUrl } = deps;

  ipcHandle(CONVERSATION_EXPORT_PDF_CHANNEL, async (event, raw): Promise<ConversationExportPdfResult> => {
    if (!isTrustedBusinessSender(event, businessWindow(), isBusinessUrl)) {
      return failure('not_business_window', '不允许此窗口发起对话导出。');
    }
    const input = raw as Partial<ConversationExportPdfInput> | null | undefined;
    if (!input || typeof input.html !== 'string' || input.html.length === 0
      || input.html.length > CONVERSATION_EXPORT_MAX_HTML_BYTES) {
      return failure('invalid_input', '导出内容无效或超出大小限制。');
    }
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : '对话导出';

    const partition = `conversation-export-${randomUUID()}`;
    const exportSession = session.fromPartition(partition);
    exportSession.setPermissionCheckHandler(() => false);
    exportSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

    const win = new BrowserWindow({
      width: 800,
      height: 1100,
      show: false,
      frame: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      backgroundColor: '#ffffff',
      webPreferences: {
        session: exportSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        offscreen: true,
        backgroundThrottling: false,
        devTools: false,
      },
    });

    try {
      const contents = win.webContents;
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      const documentUrl = `data:text/html;charset=utf-8,${encodeURIComponent(input.html)}`;
      await contents.loadURL(documentUrl);
      const pdf = await contents.printToPDF({ printBackground: true, pageSize: 'A4' });

      const host = businessWindow();
      const { canceled, filePath } = await dialog.showSaveDialog(host ?? win, {
        defaultPath: `${title}.pdf`,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) {
        return failure('canceled', '已取消导出。');
      }
      await fs.writeFile(filePath, pdf);
      return { ok: true, path: filePath };
    } catch (error) {
      return failure('pdf_failed', error instanceof Error ? error.message : 'PDF 生成失败。');
    } finally {
      if (!win.isDestroyed()) win.destroy();
      exportSession.clearStorageData().catch(() => undefined);
    }
  });
}
