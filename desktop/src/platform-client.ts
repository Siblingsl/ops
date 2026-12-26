// 平台采集的本机协议客户端（D-129 / 20 文档 §10.3、§11.2）。
// 只做「领取 → 续租 → 提交批次 → 查回执」的协议与租约，不含浏览器与 profile（属 PS04）。
// 每个请求都重新申请设备证明；已消费的挑战不能复用。

import type {
  PlatformCollectionCapability
} from './platform-capability';
import {
  PlatformCollectionUnsupportedError,
  resolvePlatformEndpoint
} from './platform-capability';

export const PLATFORM_PROTOCOL_VERSION = 1;
export const PLATFORM_PROTOCOL_V2 = 2;
const PLATFORM_ADAPTERS = Object.freeze({
  xhs: { adapterVersion: 'xhs-1', mappingVersion: 1 },
  wechat_mp: { adapterVersion: 'wechat-mp-1', mappingVersion: 1 },
  // TP-Q03：视频号 account_sync（v2）claim 必须上报冻结版本，与服务端 run 的冻结值比对。
  wechat_channels: { adapterVersion: 'channels-1', mappingVersion: 1 },
  // TP-Q04：B站 account_sync（v2）claim 必须上报冻结版本，与服务端 run 的冻结值比对；
  // 缺失时 mapping_versions 回退 0、与 run 的 mapping_version=1 不匹配，claim 永远返回空。
  bilibili: { adapterVersion: 'bilibili-1', mappingVersion: 1 }
});

// 服务端下发的固定动作与冻结目标；客户端不得自行扩大。
export interface PlatformClaimedRun {
  id: string;
  connection_id: string;
  account_id: string;
  platform: 'wechat_mp' | 'xhs';
  trigger: 'manual' | 'daily' | 'node' | 'reconnect';
  task_kind: 'probe' | 'discover' | 'collect' | 'account_sync' | 'content';
  wire_protocol_version?: number;
  operation_id?: string | null;
  operation_stage?: string;
  lease_generation: number;
  lease_expires_at: string | null;
  deadline_at: string | null;
  authorization_revision: number;
  adapter_version: string;
  mapping_version: number;
  query_scope: unknown;
  binding_snapshot: unknown;
  budget: { max_rows: number; max_bytes: number; max_duration_seconds: number };
}

export interface PlatformObservationDraft {
  row_no: number;
  scope: 'account' | 'work';
  external_account_key: string;
  external_id?: string;
  binding_revision?: number;
  publish_revision?: number;
  source: string;
  temporal_kind: 'cumulative' | 'interval' | 'current_total';
  observed_at: string;
  as_of_at?: string;
  window_start?: string;
  window_end?: string;
  adapter_version: string;
  mapping_version: number;
  values: Record<string, unknown>;
  field_paths: Record<string, string>;
  // 平台侧显示的作品发布时间（可选，RFC3339）。
  //
  // `metric_day_offset`（D1/D3/D7/D14 节点天数）完全靠 `work.published_at` 计算。
  // 没有它，多篇作品会被写成同一个绑定时刻，节点天数全部塌成 0。
  // 服务端只在作品缺发布时间（或现有值明显是采集时刻）时才回填，不覆盖手填值。
  platform_published_at?: string;
}

export interface PlatformResultBatch {
  protocol_version: number;
  lease_generation: number;
  authorization_revision: number;
  batch_seq: number;
  final_batch: boolean;
  run_status: 'succeeded' | 'partial' | 'failed' | 'canceled';
  stop_reason?: string | null;
  error_code?: string | null;
  coverage?: Record<string, unknown>;
  observations: PlatformObservationDraft[];
}

export type PlatformV2ResultType = 'account_snapshot' | 'work_catalog' | 'work_content' | 'metrics' | 'control';

export interface PlatformV2ResultBatch {
  protocol_version: 2;
  lease_generation: number;
  authorization_revision: number;
  batch_seq: number;
  final_batch: boolean;
  run_status: 'succeeded' | 'partial' | 'failed' | 'canceled';
  result_type: PlatformV2ResultType;
  data: Record<string, unknown>;
  stop_reason?: string | null;
  error_code?: string | null;
}

export interface PlatformReceipt {
  batch_seq: number;
  receipt_id: string;
  accepted: number;
  pending: number;
  rejected: number;
  duplicate: number;
  run_status: string;
  // auto_adopt 开启时，投影失败的行数与第一条原因（服务端 DEV-PS46 起返回）。
  // 观测本身已入库（accepted 仍计入），但没进正式指标。
  // 不消费这两个字段的话，用户只会看到"采集成功"，以为数据已生效——
  // 这类"静默半成功"比彻底失败更难发现。
  adopt_errors?: number;
  adopt_reason?: string;
}

// signedRequest 由主进程实现：拿到授权信息、设备密钥并完成一次挑战握手。
// 采集工作进程不持有 OPS Cookie、密码或设备私钥，全部由主进程代办。
export interface PlatformSignedRequest {
  (operation: string, method: string, path: string, body: unknown): Promise<unknown>;
}

const MAX_FINAL_BATCH_RETRIES = 1;
const V2_BATCH_BYTES = Object.freeze({
  account_snapshot: 512 << 10,
  work_catalog: 512 << 10,
  work_content: 2 << 20,
  metrics: 512 << 10,
  control: 512 << 10
} satisfies Record<PlatformV2ResultType, number>);
const V2_BATCH_ROWS = Object.freeze({
  account_snapshot: 1,
  work_catalog: 25,
  work_content: 10,
  metrics: 25,
  control: 0
} satisfies Record<PlatformV2ResultType, number>);
const V2_RESULT_TYPE_LIMIT = Object.freeze({
  account_snapshot: ['v2_account_batch_bytes', 'account_batch_bytes'],
  work_catalog: ['v2_catalog_batch_bytes', 'catalog_batch_bytes'],
  work_content: ['v2_content_batch_bytes', 'content_batch_bytes'],
  metrics: ['results_bytes', 'metrics_batch_bytes'],
  control: ['v2_account_batch_bytes', 'account_batch_bytes']
} satisfies Record<PlatformV2ResultType, [string, string]>);

export class PlatformClient {
  private readonly capability: PlatformCollectionCapability;
  private readonly sign: PlatformSignedRequest;
  private currentRun: PlatformClaimedRun | null = null;
  private nextBatchSeq = 0;
  private acceptedRows = 0;
  private submittedContentBytes = 0;

  constructor(capability: PlatformCollectionCapability, sign: PlatformSignedRequest) {
    if (!capability.enabled) {
      throw new PlatformCollectionUnsupportedError('服务端尚未启用平台数据采集。');
    }
    this.capability = capability;
    this.sign = sign;
  }

  async presence(): Promise<void> {
    const endpoint = resolvePlatformEndpoint(this.capability, 'platform.presence');
    await this.sign('platform.presence', endpoint.method, endpoint.path, {});
  }

  // P0-4（CF-P2-CXEF-06）：评论单条上报（设备证明操作 platform.comment.ingest）。
  // 只接受单条结果信封（桌面 toCommentResult 恒 1 条）；逐条调用，不批量。
  // 服务端按连接归属核对 external_account_key 并单条幂等写入 comment_inbox。
  async submitComment(result: { schema: string; platform: string; external_account_key: string; items: ReadonlyArray<unknown> }): Promise<{ id: string; inserted: boolean; note?: string }> {
    // 旧服务端没有该操作时如实拒绝，不静默丢弃。
    const endpoint = resolvePlatformEndpoint(this.capability, 'platform.comment.ingest');
    return await this.sign('platform.comment.ingest', endpoint.method, endpoint.path, result) as { id: string; inserted: boolean; note?: string };
  }

  // REF41 F4：采集解析失败结构化上报（设备证明 operation platform.parser.events）。
  // 只上报字段/错误码/页面指纹，不传 Cookie、账号或原始正文；服务端仍做字段级脱敏。
  async submitParserEvents(events: ReadonlyArray<{
    platform: string;
    adapter_version: string;
    page_url: string;
    page_hash: string;
    field: string;
    error_code: string;
    detail?: unknown;
  }>): Promise<{ received: number; inserted: number }> {
    const endpoint = resolvePlatformEndpoint(this.capability, 'platform.parser.events');
    return await this.sign('platform.parser.events', endpoint.method, endpoint.path, { events }) as { received: number; inserted: number };
  }

  // adopt 接管一条**已经在别处领取**的 run。
  //
  // 后台循环先用一个 client 实例 claim，再把 run 交给采集流程；采集流程内部会新建自己的
  // client（它要独立的提交状态）。那个新实例必须知道"已经有一条 run 在手"，
  // 否则 heartbeat/submit 会报"当前没有已领取的平台采集任务"。
  adopt(run: PlatformClaimedRun): void {
    this.currentRun = run;
    this.nextBatchSeq = 0;
    this.acceptedRows = 0;
    this.submittedContentBytes = 0;
  }

  // claim 一次只取一条 run；没有任务时返回 null，调用方等下个 60 秒轮询。
  async claim(): Promise<PlatformClaimedRun | null> {
    const endpoint = resolvePlatformEndpoint(this.capability, 'platform.run.claim');
    const v2 = this.capability.v2?.enabled === true && this.capability.protocol_versions.includes(PLATFORM_PROTOCOL_V2)
      ? this.capability.v2
      : undefined;
    const claimBody = v2 ? {
      protocol_versions: [PLATFORM_PROTOCOL_VERSION, PLATFORM_PROTOCOL_V2],
      task_kinds: v2.task_kinds,
      result_types: v2.result_types,
      adapter_versions: Object.fromEntries(Object.entries(PLATFORM_ADAPTERS).map(([platform, value]) => [platform, value.adapterVersion])),
      mapping_versions: Object.fromEntries(Object.entries(PLATFORM_ADAPTERS).map(([platform, value]) => [platform, value.mappingVersion]))
    } : { protocol_versions: [PLATFORM_PROTOCOL_VERSION] };
    const payload = (await this.sign('platform.run.claim', endpoint.method, endpoint.path, claimBody)) as {
      run?: PlatformClaimedRun | null;
    };
    if (!payload.run) {
      this.currentRun = null;
      return null;
    }
    this.currentRun = payload.run;
    this.nextBatchSeq = 0;
    this.acceptedRows = 0;
    this.submittedContentBytes = 0;
    return payload.run;
  }

  // heartbeat 返回取消状态；取消后必须立即停止并在终批报告 canceled。
  async heartbeat(): Promise<{ canceled: boolean; leaseExpiresAt: string | null }> {
    const run = this.requireRun();
    const endpoint = this.runEndpoint(run, 'heartbeat');
    const payload = (await this.sign('platform.run.heartbeat', endpoint.method, endpoint.path, {
      lease_generation: run.lease_generation
    })) as { canceled?: boolean; lease_expires_at?: string | null };
    return { canceled: payload.canceled === true, leaseExpiresAt: payload.lease_expires_at ?? null };
  }

  // submit 提交一个批次。终批失败（响应丢失）时只在同内容下重试一次，
  // 服务端按 (run, generation, batch_seq) 幂等，重试不会重复写观测。
  async submit(batch: Omit<PlatformResultBatch, 'protocol_version' | 'lease_generation' | 'authorization_revision' | 'batch_seq'>): Promise<PlatformReceipt> {
    const run = this.requireRun();
    if ((run.wire_protocol_version ?? PLATFORM_PROTOCOL_VERSION) !== PLATFORM_PROTOCOL_VERSION) {
      throw new Error('v2 任务必须使用类型化结果提交。');
    }
    if (this.acceptedRows + batch.observations.length > run.budget.max_rows) {
      throw new Error('本次任务已达读取预算，请以 partial 结束并保存游标。');
    }
    const body: PlatformResultBatch = {
      protocol_version: PLATFORM_PROTOCOL_VERSION,
      lease_generation: run.lease_generation,
      authorization_revision: run.authorization_revision,
      batch_seq: this.nextBatchSeq,
      ...batch
    };
    let lastError: unknown;
    for (let attempt = 0; attempt <= MAX_FINAL_BATCH_RETRIES; attempt += 1) {
      try {
        const receipt = await this.sendBatch(run, body);
        this.nextBatchSeq += 1;
        this.acceptedRows += receipt.accepted;
        return receipt;
      } catch (error) {
        lastError = error;
        // 只在终批重试：非终批重试会让游标与批次序错位。
        if (!body.final_batch) break;
      }
    }
    throw lastError;
  }

  async submitV2(
    resultType: PlatformV2ResultType,
    data: Record<string, unknown>,
    outcome: { status?: 'succeeded' | 'partial' | 'failed' | 'canceled'; stopReason?: string | null; errorCode?: string | null } = {}
  ): Promise<PlatformReceipt> {
    const run = this.requireRun();
    if (run.wire_protocol_version !== PLATFORM_PROTOCOL_V2) throw new Error('当前任务不支持协议 v2。');
    const v2Capability = this.capability.v2;
    if (!v2Capability?.enabled || !v2Capability.result_types.includes(resultType)) throw new Error('服务端未公布此 v2 结果类型。');
    if (resultType === 'control' && !outcome.status) throw new Error('control 结果必须给出 run 状态。');
    if (resultType !== 'control' && outcome.status && outcome.status !== 'succeeded') throw new Error('只有 control 结果可以结束 v2 任务。');
    const rowCount = Array.isArray(data.items) ? data.items.length
      : Array.isArray(data.observations) ? data.observations.length
        : resultType === 'account_snapshot' ? 1 : 0;
    if (rowCount > V2_BATCH_ROWS[resultType]) throw new Error('该类型的结果行数超过单批上限。');
    if (this.acceptedRows + rowCount > run.budget.max_rows) throw new Error('本次任务已达读取预算，请以 partial 结束并保存游标。');
    const body: PlatformV2ResultBatch = {
      protocol_version: PLATFORM_PROTOCOL_V2,
      lease_generation: run.lease_generation,
      authorization_revision: run.authorization_revision,
      batch_seq: this.nextBatchSeq,
      final_batch: resultType === 'control',
      run_status: outcome.status ?? 'succeeded',
      result_type: resultType,
      data,
      ...(outcome.stopReason !== undefined ? { stop_reason: outcome.stopReason } : {}),
      ...(outcome.errorCode !== undefined ? { error_code: outcome.errorCode } : {})
    };
    const batchBytes = Buffer.byteLength(JSON.stringify(body), 'utf8');
    const [outerLimitName, v2LimitName] = V2_RESULT_TYPE_LIMIT[resultType];
    const advertisedBatchLimit = Math.min(
      this.capability.limits[outerLimitName] ?? V2_BATCH_BYTES[resultType],
      v2Capability.limits[v2LimitName] ?? V2_BATCH_BYTES[resultType]
    );
    const advertisedRequestLimit = this.capability.limits.results_bytes ?? (2 << 20);
    if (batchBytes > V2_BATCH_BYTES[resultType] || batchBytes > advertisedBatchLimit || batchBytes > advertisedRequestLimit) {
      throw new Error('该类型的结果批次超过本机协商上限，未发送到服务端。');
    }
    const contentBytes = resultType === 'work_content' ? Buffer.byteLength(JSON.stringify(data), 'utf8') : 0;
    const maxContentRunBytes = Math.min(v2Capability.limits.content_run_bytes ?? (8 << 20), 8 << 20);
    if (this.submittedContentBytes + contentBytes > maxContentRunBytes) {
      throw new Error('本次正文同步已达 run 字节上限，请以 partial 结束并保存游标。');
    }
    let receipt: PlatformReceipt;
    try {
      receipt = await this.sendBatch(run, body);
    } catch (error) {
      // 服务端可能已提交事务而回包丢失；先查同一批次，不用不同内容占用原序号。
      const saved = await this.receipt(this.nextBatchSeq);
      if (!saved) throw error;
      receipt = saved;
    }
    this.nextBatchSeq += 1;
    this.acceptedRows += receipt.accepted;
    this.submittedContentBytes += contentBytes;
    return receipt;
  }

  // receipt 在网络失败后查询已提交批次的回执；它不延长租约。
  async receipt(batchSeq: number): Promise<PlatformReceipt | null> {
    const run = this.requireRun();
    const endpoint = this.runEndpoint(run, 'receipt', batchSeq);
    try {
      return (await this.sign('platform.run.receipt', endpoint.method, endpoint.path, {})) as PlatformReceipt;
    } catch {
      return null;
    }
  }

  private async sendBatch(run: PlatformClaimedRun, body: PlatformResultBatch | PlatformV2ResultBatch): Promise<PlatformReceipt> {
    const endpoint = this.runEndpoint(run, 'results');
    return (await this.sign('platform.run.result', endpoint.method, endpoint.path, body)) as PlatformReceipt;
  }

  private runEndpoint(run: PlatformClaimedRun, action: 'heartbeat' | 'results' | 'receipt', seq?: number): { method: string; path: string } {
    switch (action) {
      case 'heartbeat':
        return { method: 'POST', path: `/api/v1/desktop/platform/runs/${encodeURIComponent(run.id)}/heartbeat` };
      case 'results':
        return { method: 'POST', path: `/api/v1/desktop/platform/runs/${encodeURIComponent(run.id)}/results` };
      case 'receipt':
        if (!Number.isInteger(seq) || (seq as number) < 0) throw new Error('回执序号无效。');
        return { method: 'GET', path: `/api/v1/desktop/platform/runs/${encodeURIComponent(run.id)}/receipts/${seq}` };
    }
  }

  async withHeartbeat<T>(task: () => Promise<T>, intervalMs = 20_000): Promise<{ value: T | null; canceled: boolean }> {
    if ((await this.heartbeat()).canceled) return { value: null, canceled: true };

    let canceled = false;
    let heartbeatError: unknown = null;
    let inFlight: Promise<void> | null = null;
    const beat = () => {
      if (inFlight) return;
      inFlight = this.heartbeat().then(({ canceled: wasCanceled }) => {
        canceled ||= wasCanceled;
        heartbeatError = null;
      }).catch((error: unknown) => {
        heartbeatError = error;
      }).finally(() => {
        inFlight = null;
      });
    };
    const timer = setInterval(beat, intervalMs);
    try {
      const value = await task();
      clearInterval(timer);
      if (inFlight) await inFlight;
      if (heartbeatError) throw heartbeatError;
      return { value, canceled };
    } finally {
      clearInterval(timer);
      if (inFlight) await inFlight;
    }
  }

  private requireRun(): PlatformClaimedRun {
    if (!this.currentRun) throw new Error('当前没有已领取的平台采集任务。');
    return this.currentRun;
  }
}

export function buildPlatformCatalogCompletion(input: {
  enumerationComplete: boolean;
  uncertainBoundary: boolean;
  incompleteReason: string | null;
  hasMore: boolean;
  nextPage: number;
  partition: string;
  totalCount: number | null;
  observedAt: string;
}): { data: Record<string, unknown>; outcome: { status: 'succeeded' | 'partial'; stopReason: string | null } } {
  const data: Record<string, unknown> = {
    partition: input.partition, consistency: 'best_effort', observed_at: input.observedAt
  };
  if (input.enumerationComplete && !input.uncertainBoundary) {
    return { data: { ...data, state: 'complete', enumeration_complete: true,
      ...(input.totalCount !== null ? { total_count: input.totalCount } : {}) },
      outcome: { status: 'succeeded', stopReason: null } };
  }
  const canContinue = !input.uncertainBoundary && input.incompleteReason === 'page_budget' && input.hasMore;
  const reason = canContinue ? 'page_budget' : 'catalog_inconsistent';
  return { data: { ...data, state: 'partial', reason, ...(canContinue ? { next_page: input.nextPage } : {}) },
    outcome: { status: 'partial', stopReason: reason } };
}

// platformV1CoverageStopReason 把适配器 coverage.incomplete_reason 收敛到 v1 终批允许的
// stop_reason 枚举（20 §11.3：budget/login_required/…）。page_repeated 等覆盖原因只留在
// coverage，不能再当 stop_reason 上报（服务端虽已兜底折叠，客户端应主动发合法枚举）。
export function platformV1CoverageStopReason(incompleteReason: string | null): string | null {
  if (incompleteReason === 'page_budget') return 'budget';
  return null;
}

// buildFailedBatch 是失败终批的固定形状：可以带 0 条观测，服务端据此把 run 置终态。
export function buildFailedBatch(
  leaseGeneration: number,
  authorizationRevision: number,
  batchSeq: number,
  outcome: { status: 'failed' | 'canceled' | 'partial'; stopReason: string; errorCode: string | null; observations?: PlatformObservationDraft[] }
): PlatformResultBatch {
  return {
    protocol_version: PLATFORM_PROTOCOL_VERSION,
    lease_generation: leaseGeneration,
    authorization_revision: authorizationRevision,
    batch_seq: batchSeq,
    final_batch: true,
    run_status: outcome.status,
    stop_reason: outcome.stopReason,
    error_code: outcome.errorCode,
    observations: outcome.observations ?? []
  };
}
