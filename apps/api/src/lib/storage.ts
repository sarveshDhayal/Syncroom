import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import type { Readable } from 'stream';
import { env } from '../config/env';

export interface StorageProvider {
  save(buffer: Buffer, originalFilename: string): Promise<string>;
  getStream(storageKey: string): Promise<Readable>;
  delete(storageKey: string): Promise<void>;
}

export class LocalDiskStorageProvider implements StorageProvider {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  async save(buffer: Buffer, originalFilename: string): Promise<string> {
    const ext = path
      .extname(originalFilename)
      .replace(/[^a-zA-Z0-9.]/g, '')
      .slice(0, 12);
    const key = `${randomUUID()}${ext}`;
    const fullPath = this.resolveSafePath(key);
    await fsp.writeFile(fullPath, buffer);
    return key;
  }

  async getStream(storageKey: string): Promise<Readable> {
    const fullPath = this.resolveSafePath(storageKey);
    await fsp.access(fullPath, fs.constants.R_OK);
    return fs.createReadStream(fullPath);
  }

  async delete(storageKey: string): Promise<void> {
    const fullPath = this.resolveSafePath(storageKey);
    await fsp.unlink(fullPath).catch(() => {});
  }

  private resolveSafePath(storageKey: string): string {
    const cleanKey = path.basename(storageKey);
    const resolved = path.resolve(this.baseDir, cleanKey);
    if (!resolved.startsWith(this.baseDir + path.sep) && resolved !== this.baseDir) {
      throw new Error('Invalid storage key path');
    }
    return resolved;
  }
}

export const storageProvider: StorageProvider = new LocalDiskStorageProvider(env.UPLOAD_DIR);
