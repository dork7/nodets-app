import path from 'path';

export const STORAGE_ROOT = path.resolve(process.cwd(), process.env.LOCAL_STORAGE_DIR || 'localStorage');

const MAX_FOLDER_LENGTH = 100;
// One or more segments of letters, digits, `.`, `_` and `-`, none starting with a dot.
const FOLDER_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

export class InvalidFolderError extends Error {
 constructor() {
  super(
   `Invalid folder name: use letters, digits, ".", "_" and "-", with "/" between folders, up to ${MAX_FOLDER_LENGTH} characters`
  );
 }
}

/** Checks a folder sent by a caller. Missing or empty means "not given", as before. */
export const parseFolder = (folder: unknown): string | undefined => {
 if (folder === undefined || folder === '') return undefined;
 if (typeof folder !== 'string' || folder.length > MAX_FOLDER_LENGTH || !FOLDER_PATTERN.test(folder)) {
  throw new InvalidFolderError();
 }
 return folder;
};

/** The absolute path of a file or folder, or null if it would fall outside the storage folder. */
export const resolveInStorage = (...parts: string[]): string | null => {
 const resolved = path.resolve(STORAGE_ROOT, path.join(...parts));
 return resolved.startsWith(STORAGE_ROOT + path.sep) ? resolved : null;
};
