import { contextBridge, ipcRenderer } from 'electron';
import {
  CONVERSATION_EXPORT_PDF_CHANNEL,
  type ConversationExportPdfInput,
  type ConversationExportPdfResult,
} from './ipc/conversation-share';

// B-06 / D-238：对话共享/导出桌面桥。只暴露固定意图，禁止通用 IPC 透传。
// PDF 由主进程 webContents.printToPDF 生成；Markdown/JSON 脱敏产物走服务端接口。
//
// 注意：Electron 业务窗口只能挂一个 preload，该桥已并入 business-ui-preload.ts
// （window.conversationShare.exportPdf）；本文件仅作留存参考，业务窗口不再引用。
const conversationShareBridge = {
  exportPdf(input: ConversationExportPdfInput): Promise<ConversationExportPdfResult> {
    return ipcRenderer.invoke(CONVERSATION_EXPORT_PDF_CHANNEL, input);
  },
};

contextBridge.exposeInMainWorld('conversationShare', conversationShareBridge);

export type ConversationShareBridge = typeof conversationShareBridge;
