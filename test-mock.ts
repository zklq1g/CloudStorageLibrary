import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AuthError,
  NotFoundError,
  TokenManager,
  createStorageProvider,
  type TokenStore,
} from "./src/index.ts";

async function testLocalMockAdapter(): Promise<void> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "cloud-storage-mock-"));
  console.log(`\n1) Testing LocalMockAdapter in temp dir: ${tempDir}`);

  try {
    // Created purely through config — zero adapter import needed.
    const storage = createStorageProvider({
      provider: "mock",
      mock: { storageDir: tempDir },
    });

    // 1. checkConnection()
    const status = await storage.checkConnection();
    assert.equal(status.ok, true);
    assert.equal(status.provider, "mock");
    console.log("   [PASS] checkConnection:", status.message);

    // 2. uploadFile() — upload two files with the SAME original name (no overwrite!)
    const fileA = await storage.uploadFile({
      fileName: "resume.pdf",
      content: Buffer.from("fake pdf bytes v1"),
      mimeType: "application/pdf",
      folder: "resumes",
    });
    const fileB = await storage.uploadFile({
      fileName: "resume.pdf",
      content: Buffer.from("second candidate resume"),
      mimeType: "application/pdf",
      folder: "resumes",
    });
    assert.notEqual(fileA.providerFileId, fileB.providerFileId);
    assert.notEqual(fileA.storagePath, fileB.storagePath);
    console.log("   [PASS] uploadFile (no overwrite):", fileA.storagePath);

    // 3. getFileMetadata()
    const meta = await storage.getFileMetadata(fileA.providerFileId);
    assert.equal(meta.size, Buffer.from("fake pdf bytes v1").byteLength);
    assert.equal(meta.mimeType, "application/pdf");
    console.log("   [PASS] getFileMetadata:", meta.fileName, `(${meta.size} bytes)`);

    // 4. downloadFile()
    const downloaded = await storage.downloadFile(fileA.providerFileId);
    assert.equal(downloaded.content.toString("utf-8"), "fake pdf bytes v1");
    console.log("   [PASS] downloadFile:", downloaded.content.toString("utf-8"));

    // 5. listFiles()
    const listed = await storage.listFiles("resumes");
    assert.equal(listed.length, 2);
    console.log("   [PASS] listFiles:", `${listed.length} files in resumes/`);

    // 6. replaceFile()
    const replaced = await storage.replaceFile({
      providerFileId: fileA.providerFileId,
      content: Buffer.from("updated resume bytes v2"),
      mimeType: "application/pdf",
    });
    const reDownloaded = await storage.downloadFile(fileA.providerFileId);
    assert.equal(reDownloaded.content.toString("utf-8"), "updated resume bytes v2");
    assert.equal(replaced.size, reDownloaded.content.byteLength);
    console.log("   [PASS] replaceFile:", reDownloaded.content.toString("utf-8"));

    // 7. deleteFile() + verify NotFoundError afterwards
    await storage.deleteFile(fileA.providerFileId);
    await storage.deleteFile(fileB.providerFileId);
    await assert.rejects(
      () => storage.getFileMetadata(fileA.providerFileId),
      NotFoundError
    );
    const afterDelete = await storage.listFiles("resumes");
    assert.equal(afterDelete.length, 0);
    console.log("   [PASS] deleteFile & NotFoundError check");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function testTokenManager(): Promise<void> {
  console.log("\n2) Testing TokenManager (silent refresh, single-flight, 401 retry)");

  let savedRefresh = "refresh-v1";
  let refreshCount = 0;

  const store: TokenStore = {
    async getRefreshToken() {
      return savedRefresh;
    },
    async saveRefreshToken(next) {
      savedRefresh = next;
    },
  };

  const manager = new TokenManager({
    store,
    refreshFn: async (token) => {
      refreshCount += 1;
      await new Promise((r) => setTimeout(r, 20)); // simulate tiny network delay
      return {
        accessToken: `access-for-${token}-#${refreshCount}`,
        refreshToken: `refresh-v${refreshCount + 1}`,
        expiresInSeconds: 3600,
      };
    },
  });

  // Parallel calls while empty should trigger ONLY ONE refresh (single-flight).
  const [t1, t2, t3] = await Promise.all([
    manager.getAccessToken(),
    manager.getAccessToken(),
    manager.getAccessToken(),
  ]);
  assert.equal(refreshCount, 1);
  assert.equal(t1, t2);
  assert.equal(t2, t3);
  assert.equal(savedRefresh, "refresh-v2");
  console.log("   [PASS] single-flight refresh & rotation (count =", refreshCount, ")");

  // Simulate a 401 once: executeWithAuth should refresh once and retry automatically.
  let attempts = 0;
  const result = await manager.executeWithAuth(async (token) => {
    attempts += 1;
    if (attempts === 1) {
      throw new AuthError("Token expired", 401);
    }
    return `ok-with-${token}`;
  });
  assert.equal(attempts, 2);
  assert.equal(refreshCount, 2);
  assert.equal(savedRefresh, "refresh-v3");
  console.log("   [PASS] 401 auto-refresh & retry:", result);
}

await testLocalMockAdapter();
await testTokenManager();
console.log("\nAll Day 2 tests passed!");
