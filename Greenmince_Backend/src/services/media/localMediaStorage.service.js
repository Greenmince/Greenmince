import { copyFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { AppError } from '../../utils/AppError.js';

function safePath(root, key) {
  if (typeof key !== 'string' || key.includes('\\') || isAbsolute(key)) {
    throw new AppError('Media storage key is invalid.', 500, 'MEDIA_STORAGE_FAILURE');
  }
  const resolvedRoot = resolve(root);
  const resolvedFile = resolve(resolvedRoot, key);
  const fromRoot = relative(resolvedRoot, resolvedFile);
  if (!fromRoot || fromRoot.startsWith(`..${sep}`) || fromRoot === '..' || isAbsolute(fromRoot)) {
    throw new AppError('Media storage key is invalid.', 500, 'MEDIA_STORAGE_FAILURE');
  }
  return resolvedFile;
}

export function createLocalMediaStorage(root) {
  if (typeof root !== 'string' || !root.trim())
    throw new TypeError('A media storage root is required.');

  return {
    async write(key, bytes) {
      const target = safePath(root, key);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
    },
    async copy(sourceKey, destinationKey) {
      const source = safePath(root, sourceKey);
      const destination = safePath(root, destinationKey);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(source, destination, constants.COPYFILE_EXCL);
    },
    async read(key) {
      return readFile(safePath(root, key));
    },
    async remove(key) {
      try {
        await unlink(safePath(root, key));
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    },
  };
}
