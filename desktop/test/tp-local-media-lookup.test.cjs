// TP-D06：media/local-media-lookup.ts 定向单测（临时目录 + 注入假 decrypt，不碰真实用户目录与真实 safeStorage）。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  LOCAL_MEDIA_INDEX_FILENAME,
  READ_ONLY_MEDIA_INDEX_ERROR,
  localMediaIndexFilePath,
  createReadOnlyLocalMediaIndexStore,
  findEntryInIndex,
  readLocalMediaIndex,
  readLocalMediaIndexEntry,
  hashFileSha256,
} = require('../.build/media/local-media-lookup.js');

const XOR_KEY = 0x5a;

// 模拟设备绑定的假加密：不同设备使用不同 key，跨设备解密抛错（类似 safeStorage 换机解不开）。
function makeDeviceCrypto(keyByte) {
  const magic = Buffer.from([0x4f, 0x50, 0x53, keyByte]);
  return {
    encrypt(plaintext) {
      const buf = Buffer.from(plaintext, 'utf8');
      for (let i = 0; i < buf.length; i += 1) buf[i] ^= keyByte;
      return Buffer.concat([magic, buf]);
    },
    decrypt(ciphertext) {
      const raw = Buffer.from(ciphertext);
      if (raw.length < 4 || !raw.subarray(0, 4).equals(magic)) {
        throw new Error('inauthentic ciphertext');
      }
      const buf = raw.subarray(4);
      for (let i = 0; i < buf.length; i += 1) buf[i] ^= keyByte;
      return buf.toString('utf8');
    },
  };
}

function makeFixtureEntry(assetId, localPath) {
  return {
    mediaAssetId: assetId,
    localPath,
    mtimeMs: 1735000000000,
    sha256: crypto.createHash('sha256').update(`sha:${assetId}`).digest('hex'),
    fileName: path.basename(localPath),
  };
}

function writeEncryptedIndex(filePath, index, cryptoHelper) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, cryptoHelper.encrypt(JSON.stringify(index)));
}

function snapshotFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  return {
    bytes: fs.readFileSync(filePath),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

function withTempDir(fn) {
  return async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-tp-d06-'));
    t.after(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
    await fn(dir, t);
  };
}

test('导出签名与模块独立性：不含 main.ts 依赖，hashFileSha256 复用可用', async (t) => {
  assert.equal(typeof readLocalMediaIndexEntry, 'function');
  assert.equal(typeof readLocalMediaIndex, 'function');
  assert.equal(typeof findEntryInIndex, 'function');
  assert.equal(typeof createReadOnlyLocalMediaIndexStore, 'function');
  assert.equal(typeof hashFileSha256, 'function');
  assert.equal(LOCAL_MEDIA_INDEX_FILENAME, 'media-local-index.bin');

  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'media', 'local-media-lookup.ts'),
    'utf8',
  );
  assert.equal(/from\s+['"][^'"]*main['"]/.test(src), false, '不得 import main.ts');
  assert.equal(/require\(\s*['"][^'"]*main['"]\s*\)/.test(src), false, '不得 require main.ts');
  for (const loaded of Object.keys(require.cache)) {
    assert.equal(/[\\/]desktop[\\/]\.build[\\/]main\.js$/.test(loaded), false, '模块链不应加载 .build/main.js');
  }

  await withTempDir(async (dir) => {
    const videoPath = path.join(dir, 'sample.mp4');
    const content = Buffer.from('fake-mp4-content-for-sha256');
    fs.writeFileSync(videoPath, content);
    const digest = await hashFileSha256(videoPath);
    assert.equal(digest, crypto.createHash('sha256').update(content).digest('hex'));
  })(t);
});

test('findEntryInIndex：命中、未命中、空 id、原型键与异常索引均安全处理', () => {
  const entry = makeFixtureEntry('asset-1', 'D:\\videos\\a.mp4');
  const index = { 'asset-1': entry };

  assert.deepEqual(findEntryInIndex(index, 'asset-1'), entry);
  assert.equal(findEntryInIndex(index, 'missing'), null);
  assert.equal(findEntryInIndex(index, ''), null);
  assert.equal(findEntryInIndex(index, 'toString'), null);
  assert.equal(findEntryInIndex(index, '__proto__'), null);
  assert.equal(findEntryInIndex(index, 'constructor'), null);
  assert.equal(findEntryInIndex(null, 'asset-1'), null);
  assert.equal(findEntryInIndex(undefined, 'asset-1'), null);
  assert.equal(findEntryInIndex([], 'asset-1'), null);
  assert.equal(findEntryInIndex({ bad: null, bad2: 'str', bad3: { localPath: '' } }, 'bad'), null);
  assert.equal(findEntryInIndex({ bad2: 'str' }, 'bad2'), null);
  assert.equal(findEntryInIndex({ bad3: { localPath: '' } }, 'bad3'), null);
});

test('默认参数签名兼容：readLocalMediaIndexEntry(id) 单参可调用（Node 非 Electron 环境无未捕获异常）', async () => {
  // 纯 Node 下 require('electron') 无 app 对象：内部 catch 兜底返回 null，不向外抛错。
  const result = await readLocalMediaIndexEntry('any-id');
  assert.equal(result, null);
});

test('命中与未命中：临时目录加密索引按 userDataDir / filePath 均可读取，原文件与索引文件零改动', withTempDir(async (dir) => {
  const deviceA = makeDeviceCrypto(XOR_KEY);
  const userDataDir = path.join(dir, 'userDataA');
  const indexFile = localMediaIndexFilePath(userDataDir);
  assert.equal(indexFile, path.join(userDataDir, 'media-local-index.bin'));

  const videoPath = path.join(dir, 'user videos', '成片 final.mp4');
  fs.mkdirSync(path.dirname(videoPath), { recursive: true });
  fs.writeFileSync(videoPath, Buffer.from('original-video-bytes-do-not-touch'));
  const entry = {
    ...makeFixtureEntry('work-asset-001', videoPath),
    mtimeMs: fs.statSync(videoPath).mtimeMs,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(videoPath)).digest('hex'),
  };
  writeEncryptedIndex(indexFile, { [entry.mediaAssetId]: entry }, deviceA);

  const beforeVideo = snapshotFile(videoPath);
  const beforeIndex = snapshotFile(indexFile);

  // 与 §9.5 相同：传 filePath + decrypt
  const hit1 = await readLocalMediaIndexEntry(entry.mediaAssetId, {
    filePath: indexFile,
    decrypt: deviceA.decrypt,
  });
  assert.deepEqual(hit1, entry);

  // 传 userDataDir 拼路径
  const hit2 = await readLocalMediaIndexEntry(entry.mediaAssetId, {
    userDataDir,
    decrypt: deviceA.decrypt,
  });
  assert.equal(hit2.localPath, videoPath);
  assert.equal(hit2.sha256, entry.sha256);

  // 未命中返回 null
  const miss = await readLocalMediaIndexEntry('asset-not-exists', {
    userDataDir,
    decrypt: deviceA.decrypt,
  });
  assert.equal(miss, null);

  // 原视频文件与索引文件内容与 mtime 完全一致
  assert.deepEqual(snapshotFile(videoPath), beforeVideo);
  assert.deepEqual(snapshotFile(indexFile), beforeIndex);
}));

test('索引文件不存在：返回 null 且不自动创建索引文件', withTempDir(async (dir) => {
  const deviceA = makeDeviceCrypto(XOR_KEY);
  const missingFile = path.join(dir, 'nope', 'media-local-index.bin');
  const result = await readLocalMediaIndexEntry('asset-1', {
    filePath: missingFile,
    decrypt: deviceA.decrypt,
  });
  assert.equal(result, null);
  assert.equal(fs.existsSync(missingFile), false);
  assert.equal(fs.existsSync(path.dirname(missingFile)), false);
}));

test('跨 device / 跨 userData：换 userData 目录查不到、跨设备解密失败返回 null（§17 #31）', withTempDir(async (dir) => {
  const deviceA = makeDeviceCrypto(0x11);
  const deviceB = makeDeviceCrypto(0x77);
  const userDataA = path.join(dir, 'deviceA-userData');
  const userDataB = path.join(dir, 'deviceB-userData');
  const videoPath = path.join(dir, 'asset.mp4');
  fs.writeFileSync(videoPath, Buffer.from('video-on-device-A'));

  const entry = makeFixtureEntry('asset-cross-device', videoPath);
  writeEncryptedIndex(localMediaIndexFilePath(userDataA), { [entry.mediaAssetId]: entry }, deviceA);
  // 设备 B 自己的 userData 目录存在别的资产索引
  const otherEntry = makeFixtureEntry('asset-on-B', path.join(dir, 'other.mp4'));
  writeEncryptedIndex(localMediaIndexFilePath(userDataB), { [otherEntry.mediaAssetId]: otherEntry }, deviceB);

  // 1) 在另一 userData 下查设备 A 的资产：未命中 null
  assert.equal(
    await readLocalMediaIndexEntry(entry.mediaAssetId, {
      userDataDir: userDataB,
      decrypt: deviceB.decrypt,
    }),
    null,
  );

  // 2) 直接拿设备 B 的 decrypt 去读设备 A 的加密索引：解密失败返回 null，不抛错
  assert.equal(
    await readLocalMediaIndexEntry(entry.mediaAssetId, {
      userDataDir: userDataA,
      decrypt: deviceB.decrypt,
    }),
    null,
  );
  const wholeIndex = await readLocalMediaIndex({
    userDataDir: userDataA,
    decrypt: deviceB.decrypt,
  });
  assert.deepEqual(wholeIndex, {});

  // 原视频仍在且未被改动
  assert.equal(fs.readFileSync(videoPath, 'utf8'), 'video-on-device-A');
}));

test('损坏索引：坏 JSON、非对象 JSON、乱码字节、畸形条目均返回 null 而不抛异常', withTempDir(async (dir) => {
  const deviceA = makeDeviceCrypto(XOR_KEY);
  const filePath = path.join(dir, 'media-local-index.bin');
  const opts = { filePath, decrypt: deviceA.decrypt };

  // 1. decrypt 成功但 JSON 语法损坏
  fs.writeFileSync(filePath, deviceA.encrypt('{broken-json:::'));
  assert.equal(await readLocalMediaIndexEntry('asset-1', opts), null);
  assert.deepEqual(await readLocalMediaIndex(opts), {});

  // 2. 合法 JSON 但值为 null / 数组 / 原始值：不能因 index[id] 访问 null 而抛 TypeError
  for (const rawJson of ['null', '[]', '"just-a-string"', '123', 'true']) {
    fs.writeFileSync(filePath, deviceA.encrypt(rawJson));
    assert.equal(await readLocalMediaIndexEntry('asset-1', opts), null, `rawJson=${rawJson}`);
  }

  // 3. 索引值结构畸形（字符串而非对象、localPath 非字符串）
  writeEncryptedIndex(filePath, { 'asset-1': 'not-an-object', 'asset-2': { localPath: 42 } }, deviceA);
  assert.equal(await readLocalMediaIndexEntry('asset-1', opts), null);
  assert.equal(await readLocalMediaIndexEntry('asset-2', opts), null);

  // 4. 磁盘乱码导致 decrypt 抛错
  fs.writeFileSync(filePath, crypto.randomBytes(128));
  assert.equal(await readLocalMediaIndexEntry('asset-1', opts), null);

  // 5. readRaw 注入抛错也不向外抛未捕获异常
  assert.equal(
    await readLocalMediaIndexEntry('asset-1', {
      ...opts,
      readRaw: () => { throw new Error('io failure'); },
    }),
    null,
  );
}));

test('只读保护：store.save() 抛 read-only media index，writeRaw 绝不落盘', withTempDir(async (dir) => {
  const deviceA = makeDeviceCrypto(XOR_KEY);
  const filePath = path.join(dir, 'media-local-index.bin');
  const entry = makeFixtureEntry('asset-ro', path.join(dir, 'ro.mp4'));
  writeEncryptedIndex(filePath, { [entry.mediaAssetId]: entry }, deviceA);
  const before = snapshotFile(filePath);

  const store = createReadOnlyLocalMediaIndexStore({ filePath, decrypt: deviceA.decrypt });
  const loaded = await store.load();
  assert.deepEqual(loaded[entry.mediaAssetId], entry);

  await assert.rejects(
    store.save({ ...loaded, injected: makeFixtureEntry('injected', path.join(dir, 'injected.mp4')) }),
    (err) => err instanceof Error && err.message === READ_ONLY_MEDIA_INDEX_ERROR,
  );
  // 验证磁盘索引完全未被写入或改动
  assert.deepEqual(snapshotFile(filePath), before);
}));
