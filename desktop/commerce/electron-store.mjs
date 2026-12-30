import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
/** Inject Electron safeStorage from the main process after app.whenReady(). */
export function encryptedTokenStore({ safeStorage, directory }) {
  const file = path.join(directory, "commercial-device.bin");
  const check = async () => {
    if (
      !(safeStorage.isAsyncEncryptionAvailable ? await safeStorage.isAsyncEncryptionAvailable() : safeStorage.isEncryptionAvailable()) ||
      safeStorage.getSelectedStorageBackend?.() === "basic_text"
    )
      throw new Error("系统加密存储不可用，拒绝明文保存设备凭证");
  };
  return {
    async read() {
      await check();
      try {
        const bytes=await fs.readFile(file);
        const value=safeStorage.decryptStringAsync ? (await safeStorage.decryptStringAsync(bytes)).result : safeStorage.decryptString(bytes);
        if(typeof value!=="string"||!value)throw new Error("设备凭证无法读取，请重新连接账号");
        return value;
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async write(token) {
      await check();
      await fs.mkdir(directory, { recursive: true });
      const bytes=safeStorage.encryptStringAsync ? await safeStorage.encryptStringAsync(token) : safeStorage.encryptString(token);
      const temporary=file+'.'+crypto.randomUUID()+'.tmp';
      try { await fs.writeFile(temporary,bytes,{mode:0o600}); await fs.rename(temporary,file); }
      finally { await fs.rm(temporary,{force:true}); }
    },
    async clear() {
      await fs.rm(file, { force: true });
    },
  };
}
