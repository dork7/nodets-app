import { NextFunction, Response } from 'express';
import hashObject from 'object-hash';

import { CacheConfig } from '@/common/interfaces/caching';
import { RequestProps } from '@/common/interfaces/common';
import { logger } from '@/common/utils/logger';

export const cacheConfig = {
 createHash: (cacheConfig: CacheConfig[]) => {
  logger.info('Creating cache hash');
  return cacheConfig.map((item: CacheConfig) => {
   return `${hashObject({ url: item.url, query: item.query })}_#${item.ttl}`;
  });
 },
 decodeHash: (hash: string): CacheConfig => {
  const decoded = hashObject.keys(hash);
  return decoded as unknown as CacheConfig;
 },
 checkConfig: (req: RequestProps, cacheConfigHash: string[] | undefined) => {
  if (!cacheConfigHash?.length) {
   return undefined;
  }
  const queryKeys = Object.keys(req.query) ?? [];
  const url = req.url.split('?')[0];
  const hash = hashObject({
   url: url,
   query: queryKeys,
  });
  return cacheConfigHash.find((item: string) => item.split('_#')[0] === hash);
 },
 generateHashKey: (req: RequestProps) => {
  const reqToHash = {
   url: req.url,
   query: req.query,
   body: req.body,
  };
  return hashObject(reqToHash, {});
 },
 getTTL: (hash: string) => {
  return hash.split('_#')[1];
 },
};

export const cacheConfigHandler = async (req: RequestProps, res: Response, next: NextFunction) => {
 const hasCacheRule: string | undefined = cacheConfig.checkConfig(req, global.cacheHash);
 if (!hasCacheRule) {
  next();
 } else {
  const ttlRaw = cacheConfig.getTTL(hasCacheRule);
  const ttl = parseInt(ttlRaw, 10);
  req.hashKey = cacheConfig.generateHashKey(req);
  req.cacheTTL = Number.isFinite(ttl) ? ttl : undefined;
  next();
 }
};

declare global {
 var cacheHash: string[] | undefined;
}
export {};
