import assert from "node:assert/strict";
import { NotFoundError, createStorageProvider } from "./src/index.ts";

/**
 * Live smoke test for OneDriveStorageAdapter against your personal OneDrive App Folder.
 *
 * Usage:
 *   1. Run once: npm run auth:onedrive
 *   2. Then run: npm run test:onedrive
 */
async function main(): Promise<void> {
  const storage = createStorageProvider(); // reads STORAGE_PROVIDER=onedrive from .env
  console.log(`\nTesting live provider: "${storage.name}"`);

  // 1. checkConnection()
  const status = await storage.checkConnection();
  assert.equal(status.ok, true);
  console.log("   [PASS] checkConnection:", status.message);

  // 2. uploadFile() — simple PUT (<= 4 MB)
  const sampleText = `Hello from OneDriveStorageAdapter at ${new Date().toISOString()}`;
  const uploaded = await storage.uploadFile({
    fileName: "smoke-test.txt",
    content: Buffer.from(sampleText, "utf-8"),
    mimeType: "text/plain",
    folder: "poc-tests",
  });
  console.log("   [PASS] uploadFile:", uploaded.storagePath, `(id: ${uploaded.providerFileId})`);

  // 3. getFileMetadata()
  const meta = await storage.getFileMetadata(uploaded.providerFileId);
  assert.equal(meta.providerFileId, uploaded.providerFileId);
  console.log("   [PASS] getFileMetadata:", meta.fileName, `(${meta.size} bytes)`);

  // 4. downloadFile()
  const downloaded = await storage.downloadFile(uploaded.providerFileId);
  assert.equal(downloaded.content.toString("utf-8"), sampleText);
  console.log("   [PASS] downloadFile:", downloaded.content.toString("utf-8"));

  // 5. listFiles()
  const listed = await storage.listFiles("poc-tests");
  assert.ok(listed.some((f) => f.providerFileId === uploaded.providerFileId));
  console.log("   [PASS] listFiles:", `${listed.length} file(s) in poc-tests/`);

  // 6. replaceFile()
  const updatedText = `${sampleText} — REPLACED`;
  const replaced = await storage.replaceFile({
    providerFileId: uploaded.providerFileId,
    content: Buffer.from(updatedText, "utf-8"),
    mimeType: "text/plain",
  });
  const afterReplace = await storage.downloadFile(uploaded.providerFileId);
  assert.equal(afterReplace.content.toString("utf-8"), updatedText);
  console.log("   [PASS] replaceFile:", replaced.size, "bytes");

  // 7. deleteFile() + confirm NotFoundError
  await storage.deleteFile(uploaded.providerFileId);
  await assert.rejects(
    () => storage.getFileMetadata(uploaded.providerFileId),
    NotFoundError
  );
  console.log("   [PASS] deleteFile & NotFoundError check");

  console.log("\nAll 7 OneDriveStorageAdapter methods passed against real OneDrive!");
}

main().catch((err) => {
  console.error("\nOneDrive test failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
