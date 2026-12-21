const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const test = require('node:test');

const {
  LocalVideoImporter,
  memoryIndexStore,
  parseAvgFrameRate,
  hashFileSha256,
} = require('../.build/media/local-video.js');

function tempFile(content, name = 'demo.bin') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-local-video-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

test('parseAvgFrameRate 解析帧率与零值兜底', () => {
  assert.equal(parseAvgFrameRate('30/1'), 30);
  assert.equal(parseAvgFrameRate('25000/1000'), 25);
  assert.equal(parseAvgFrameRate('0/0'), null);
  assert.equal(parseAvgFrameRate(undefined), null);
});

test('hashFileSha256 流式哈希与 node crypto 一致', async () => {
  const file = tempFile('ops-video-test-content');
  const want = crypto.createHash('sha256').update('ops-video-test-content').digest('hex');
  const got = await hashFileSha256(file);
  assert.equal(got, want);
});

test('inspect：ffprobe 返回 JSON 时解析容器/编码/时长/分辨率/帧率', async () => {
  const file = tempFile('fake-video', 'demo.mp4');
  const ffprobeJson = JSON.stringify({
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, avg_frame_rate: '30/1' },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
    format: { duration: '120.0', bit_rate: '2000000' },
  });
  const importer = new LocalVideoImporter({
    storage: memoryIndexStore(),
    execFile: async () => ({ stdout: ffprobeJson }),
  });
  const meta = await importer.inspect(file);
  assert.equal(meta.probeSource, 'ffprobe');
  assert.equal(meta.degraded, false);
  assert.equal(meta.container, 'mp4');
  assert.equal(meta.videoCodec, 'h264');
  assert.equal(meta.audioCodec, 'aac');
  assert.equal(meta.durationMs, 120000);
  assert.deepEqual([meta.width, meta.height], [1080, 1920]);
  assert.equal(meta.fps, 30);
  assert.equal(meta.bitrateKbps, 2000);
});

test('inspect：ffprobe 不可用时降级为基础元数据并给出提示', async () => {
  const file = tempFile('fake-video');
  const importer = new LocalVideoImporter({
    storage: memoryIndexStore(),
    execFile: async () => {
      throw new Error('ffprobe not found');
    },
  });
  const meta = await importer.inspect(file);
  assert.equal(meta.probeSource, 'video_tag');
  assert.equal(meta.degraded, true);
  assert.ok(meta.warning.length > 0);
  assert.equal(meta.durationMs, null);
  assert.equal(meta.videoCodec, null);
});

test('extractKeyFrames：ffmpeg 返回帧缓冲时生成 JPEG dataUrl', async () => {
  const file = tempFile('fake-video');
  const importer = new LocalVideoImporter({
    storage: memoryIndexStore(),
    execFile: async () => ({ stdout: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }),
  });
  const frames = await importer.extractKeyFrames(file, 2);
  assert.equal(frames.length, 2);
  assert.match(frames[0].dataUrl, /^data:image\/jpeg;base64,/);
});

test('本机加密路径索引：登记、按 ID 与哈希查询', async () => {
  const importer = new LocalVideoImporter({ storage: memoryIndexStore() });
  await importer.recordAsset('asset-1', {
    mediaAssetId: 'asset-1',
    localPath: 'C:/media/demo.mp4',
    mtimeMs: 1234,
    sha256: 'sha-abc',
    fileName: 'demo.mp4',
  });
  const byId = await importer.lookup('asset-1');
  assert.equal(byId.localPath, 'C:/media/demo.mp4');
  const byHash = await importer.findBySha256('sha-abc');
  assert.equal(byHash.mediaAssetId, 'asset-1');
  assert.equal(await importer.findBySha256('missing'), null);
});
