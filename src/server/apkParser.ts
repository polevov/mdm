import fs from 'fs';
import zlib from 'zlib';

export interface ParsedApkMetadata {
  pkg: string | null;
  name: string | null;
  versionName: string | null;
  versionCode: number | null;
  minSdkVersion: number | null;
  targetSdkVersion: number | null;
}

interface ZipEntry {
  fileName: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const MAX_MANIFEST_BYTES = 8 * 1024 * 1024; // 8 MB safety limit
const MAX_ARSC_BYTES = 32 * 1024 * 1024; // 32 MB safety limit

const RES_STRING_POOL_TYPE = 0x0001;
const RES_TABLE_TYPE = 0x0002;
const RES_XML_TYPE = 0x0003;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;
const RES_TABLE_PACKAGE_TYPE = 0x0200;
const RES_TABLE_TYPE_TYPE = 0x0201;

const ATTR_LABEL = 0x01010001;
const ATTR_VERSION_CODE = 0x0101021b;
const ATTR_VERSION_NAME = 0x0101021c;
const ATTR_MIN_SDK = 0x0101020c;
const ATTR_TARGET_SDK = 0x01010270;

const TYPE_REFERENCE = 0x01;
const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;

function readZipEntries(fd: number, fileSize: number, targets: Set<string>): Map<string, ZipEntry> {
  const result = new Map<string, ZipEntry>();
  if (fileSize < 22) return result;

  const tailLen = Math.min(fileSize, 65557);
  const tailOffset = fileSize - tailLen;
  const tail = Buffer.allocUnsafe(tailLen);
  fs.readSync(fd, tail, 0, tailLen, tailOffset);

  let eocdPos = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      const commentLen = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLen <= tailLen) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) return result;

  let cdSize = tail.readUInt32LE(eocdPos + 12);
  let cdOffset = tail.readUInt32LE(eocdPos + 16);

  // Handle ZIP64 EOCD if standard fields are maxed out
  if (cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locPos = eocdPos - 20;
    if (locPos >= 0 && tail.readUInt32LE(locPos) === 0x07064b50) {
      const zip64Offset = Number(tail.readBigUInt64LE(locPos + 8));
      if (zip64Offset >= 0 && zip64Offset + 56 <= fileSize) {
        const z64 = Buffer.allocUnsafe(56);
        fs.readSync(fd, z64, 0, 56, zip64Offset);
        if (z64.readUInt32LE(0) === 0x06064b50) {
          cdSize = Number(z64.readBigUInt64LE(40));
          cdOffset = Number(z64.readBigUInt64LE(48));
        }
      }
    }
  }

  if (cdSize <= 0 || cdSize > 32 * 1024 * 1024 || cdOffset < 0 || cdOffset + cdSize > fileSize) {
    return result;
  }

  const cdBuf = Buffer.allocUnsafe(cdSize);
  fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);

  let pos = 0;
  while (pos + 46 <= cdBuf.length) {
    if (cdBuf.readUInt32LE(pos) !== 0x02014b50) break;
    const compressionMethod = cdBuf.readUInt16LE(pos + 10);
    let compressedSize = cdBuf.readUInt32LE(pos + 20);
    let uncompressedSize = cdBuf.readUInt32LE(pos + 24);
    const nameLen = cdBuf.readUInt16LE(pos + 28);
    const extraLen = cdBuf.readUInt16LE(pos + 30);
    const commentLen = cdBuf.readUInt16LE(pos + 32);
    let localHeaderOffset = cdBuf.readUInt32LE(pos + 42);

    if (pos + 46 + nameLen + extraLen + commentLen > cdBuf.length) break;

    const fileName = cdBuf.toString('utf8', pos + 46, pos + 46 + nameLen);

    if (targets.has(fileName)) {
      if (
        compressedSize === 0xffffffff ||
        uncompressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff
      ) {
        // Parse ZIP64 extra field (header ID 0x0001)
        let ePos = pos + 46 + nameLen;
        const eEnd = ePos + extraLen;
        while (ePos + 4 <= eEnd) {
          const headerId = cdBuf.readUInt16LE(ePos);
          const dataSize = cdBuf.readUInt16LE(ePos + 2);
          ePos += 4;
          if (headerId === 0x0001 && ePos + dataSize <= eEnd) {
            let fPos = ePos;
            if (uncompressedSize === 0xffffffff && fPos + 8 <= ePos + dataSize) {
              uncompressedSize = Number(cdBuf.readBigUInt64LE(fPos));
              fPos += 8;
            }
            if (compressedSize === 0xffffffff && fPos + 8 <= ePos + dataSize) {
              compressedSize = Number(cdBuf.readBigUInt64LE(fPos));
              fPos += 8;
            }
            if (localHeaderOffset === 0xffffffff && fPos + 8 <= ePos + dataSize) {
              localHeaderOffset = Number(cdBuf.readBigUInt64LE(fPos));
            }
            break;
          }
          ePos += dataSize;
        }
      }

      result.set(fileName, {
        fileName,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
      if (result.size === targets.size) break;
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return result;
}

function extractZipEntry(fd: number, fileSize: number, entry: ZipEntry, maxBytes: number): Buffer | null {
  if (entry.uncompressedSize > maxBytes || entry.compressedSize > maxBytes) return null;
  if (entry.localHeaderOffset < 0 || entry.localHeaderOffset + 30 > fileSize) return null;

  const localHeader = Buffer.allocUnsafe(30);
  fs.readSync(fd, localHeader, 0, 30, entry.localHeaderOffset);
  if (localHeader.readUInt32LE(0) !== 0x04034b50) return null;

  const localNameLen = localHeader.readUInt16LE(26);
  const localExtraLen = localHeader.readUInt16LE(28);
  const dataOffset = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
  if (dataOffset + entry.compressedSize > fileSize) return null;

  const raw = Buffer.allocUnsafe(entry.compressedSize);
  fs.readSync(fd, raw, 0, entry.compressedSize, dataOffset);

  if (entry.compressionMethod === 0) {
    return raw;
  }
  if (entry.compressionMethod === 8) {
    return zlib.inflateRawSync(raw, { maxOutputLength: maxBytes });
  }
  return null;
}

function parseStringPool(buf: Buffer, offset: number): string[] {
  if (offset + 28 > buf.length) return [];
  const headerSize = buf.readUInt16LE(offset + 2);
  const chunkSize = buf.readUInt32LE(offset + 4);
  const stringCount = buf.readUInt32LE(offset + 8);
  const flags = buf.readUInt32LE(offset + 16);
  const stringsStart = buf.readUInt32LE(offset + 20);
  const isUtf8 = (flags & (1 << 8)) !== 0;

  const chunkEnd = Math.min(buf.length, offset + chunkSize);
  const offsetsStart = offset + headerSize;
  const dataBase = offset + stringsStart;
  const strings: string[] = [];

  for (let i = 0; i < stringCount; i++) {
    const idxPos = offsetsStart + i * 4;
    if (idxPos + 4 > chunkEnd) break;
    const strOffset = buf.readUInt32LE(idxPos);
    let pos = dataBase + strOffset;
    if (pos >= chunkEnd) {
      strings.push('');
      continue;
    }

    if (isUtf8) {
      // Skip UTF-16 length (1 or 2 bytes)
      const first = buf[pos++];
      if ((first & 0x80) !== 0 && pos < chunkEnd) pos++;
      if (pos >= chunkEnd) {
        strings.push('');
        continue;
      }
      // Read UTF-8 byte length (1 or 2 bytes)
      let byteLen = buf[pos++];
      if ((byteLen & 0x80) !== 0 && pos < chunkEnd) {
        byteLen = ((byteLen & 0x7f) << 8) | buf[pos++];
      }
      const end = Math.min(chunkEnd, pos + byteLen);
      strings.push(buf.toString('utf8', pos, end));
    } else {
      if (pos + 2 > chunkEnd) {
        strings.push('');
        continue;
      }
      let charLen = buf.readUInt16LE(pos);
      pos += 2;
      if ((charLen & 0x8000) !== 0 && pos + 2 <= chunkEnd) {
        charLen = ((charLen & 0x7fff) << 16) | buf.readUInt16LE(pos);
        pos += 2;
      }
      const end = Math.min(chunkEnd, pos + charLen * 2);
      strings.push(buf.toString('utf16le', pos, end));
    }
  }

  return strings;
}

interface ManifestRawResult {
  pkg: string | null;
  labelString: string | null;
  labelResId: number | null;
  versionName: string | null;
  versionNameResId: number | null;
  versionCode: number | null;
  minSdkVersion: number | null;
  targetSdkVersion: number | null;
}

function parseBinaryManifest(buf: Buffer): ManifestRawResult {
  const res: ManifestRawResult = {
    pkg: null,
    labelString: null,
    labelResId: null,
    versionName: null,
    versionNameResId: null,
    versionCode: null,
    minSdkVersion: null,
    targetSdkVersion: null,
  };

  if (buf.length < 8 || buf.readUInt16LE(0) !== RES_XML_TYPE) return res;

  let pos = buf.readUInt16LE(2);
  let stringPool: string[] = [];
  let resourceMap: number[] = [];

  while (pos + 8 <= buf.length) {
    const chunkType = buf.readUInt16LE(pos);
    const headerSize = buf.readUInt16LE(pos + 2);
    const chunkSize = buf.readUInt32LE(pos + 4);
    if (chunkSize < 8 || pos + chunkSize > buf.length) break;

    if (chunkType === RES_STRING_POOL_TYPE) {
      stringPool = parseStringPool(buf, pos);
    } else if (chunkType === RES_XML_RESOURCE_MAP_TYPE) {
      const count = Math.floor((chunkSize - headerSize) / 4);
      resourceMap = [];
      for (let i = 0; i < count; i++) {
        resourceMap.push(buf.readUInt32LE(pos + headerSize + i * 4));
      }
    } else if (chunkType === RES_XML_START_ELEMENT_TYPE && pos + headerSize + 20 <= buf.length) {
      const extPos = pos + headerSize;
      const nameIdx = buf.readInt32LE(extPos + 4);
      const attrStart = buf.readUInt16LE(extPos + 8);
      const attrSize = buf.readUInt16LE(extPos + 10);
      const attrCount = buf.readUInt16LE(extPos + 12);
      const tagName = nameIdx >= 0 && nameIdx < stringPool.length ? stringPool[nameIdx] : '';

      if (tagName === 'manifest' || tagName === 'application' || tagName === 'uses-sdk') {
        const attrsBase = extPos + attrStart;
        for (let i = 0; i < attrCount; i++) {
          const aPos = attrsBase + i * attrSize;
          if (aPos + 20 > pos + chunkSize) break;
          const attrNameIdx = buf.readInt32LE(aPos + 4);
          const rawValueIdx = buf.readInt32LE(aPos + 8);
          const dataType = buf.readUInt8(aPos + 15);
          const data = buf.readInt32LE(aPos + 16);
          const dataU32 = buf.readUInt32LE(aPos + 16);

          const attrName =
            attrNameIdx >= 0 && attrNameIdx < stringPool.length ? stringPool[attrNameIdx] : '';
          const attrResId =
            attrNameIdx >= 0 && attrNameIdx < resourceMap.length ? resourceMap[attrNameIdx] : 0;

          const strVal =
            dataType === TYPE_STRING && data >= 0 && data < stringPool.length
              ? stringPool[data]
              : rawValueIdx >= 0 && rawValueIdx < stringPool.length
                ? stringPool[rawValueIdx]
                : null;

          if (tagName === 'manifest') {
            if (attrName === 'package' && strVal) {
              res.pkg = strVal;
            } else if (attrResId === ATTR_VERSION_CODE || attrName === 'versionCode') {
              if (dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX) {
                res.versionCode = data;
              }
            } else if (attrResId === ATTR_VERSION_NAME || attrName === 'versionName') {
              if (strVal) {
                res.versionName = strVal;
              } else if (dataType === TYPE_REFERENCE) {
                res.versionNameResId = dataU32;
              }
            }
          } else if (tagName === 'application') {
            if (attrResId === ATTR_LABEL || attrName === 'label') {
              if (dataType === TYPE_REFERENCE && dataU32 !== 0) {
                res.labelResId = dataU32;
              } else if (strVal) {
                res.labelString = strVal;
              }
            }
          } else if (tagName === 'uses-sdk') {
            if (attrResId === ATTR_MIN_SDK || attrName === 'minSdkVersion') {
              if (dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX) {
                res.minSdkVersion = data;
              }
            } else if (attrResId === ATTR_TARGET_SDK || attrName === 'targetSdkVersion') {
              if (dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX) {
                res.targetSdkVersion = data;
              }
            }
          }
        }
      }
    }

    pos += chunkSize;
  }

  return res;
}

function resolveArscStrings(buf: Buffer, targetIds: Set<number>): Map<number, string> {
  const resolved = new Map<number, { value: string; score: number }>();
  if (targetIds.size === 0 || buf.length < 12 || buf.readUInt16LE(0) !== RES_TABLE_TYPE) {
    return new Map();
  }

  const byPkgType = new Map<string, Set<number>>();
  for (const id of targetIds) {
    const pkgId = (id >>> 24) & 0xff;
    const typeId = (id >>> 16) & 0xff;
    const key = `${pkgId}:${typeId}`;
    let set = byPkgType.get(key);
    if (!set) {
      set = new Set();
      byPkgType.set(key, set);
    }
    set.add(id & 0xffff);
  }

  let globalStrings: string[] = [];
  let pos = buf.readUInt16LE(2);

  while (pos + 8 <= buf.length) {
    const chunkType = buf.readUInt16LE(pos);
    const headerSize = buf.readUInt16LE(pos + 2);
    const chunkSize = buf.readUInt32LE(pos + 4);
    if (chunkSize < 8 || pos + chunkSize > buf.length) break;

    if (chunkType === RES_STRING_POOL_TYPE) {
      globalStrings = parseStringPool(buf, pos);
    } else if (chunkType === RES_TABLE_PACKAGE_TYPE && pos + headerSize <= buf.length) {
      const pkgId = buf.readUInt32LE(pos + 8);
      const pkgEnd = pos + chunkSize;
      let innerPos = pos + headerSize;

      while (innerPos + 8 <= pkgEnd) {
        const innerType = buf.readUInt16LE(innerPos);
        const innerHeaderSize = buf.readUInt16LE(innerPos + 2);
        const innerChunkSize = buf.readUInt32LE(innerPos + 4);
        if (innerChunkSize < 8 || innerPos + innerChunkSize > pkgEnd) break;

        if (innerType === RES_TABLE_TYPE_TYPE && innerPos + 20 <= pkgEnd) {
          const typeId = buf.readUInt8(innerPos + 8);
          const wantedEntries = byPkgType.get(`${pkgId}:${typeId}`);
          if (wantedEntries && wantedEntries.size > 0) {
            const flags = buf.readUInt8(innerPos + 9);
            const entryCount = buf.readUInt32LE(innerPos + 12);
            const entriesStart = buf.readUInt32LE(innerPos + 16);

            // Language code lives at config offset (innerPos + 20) + 8 (2 ASCII bytes)
            let lang = '';
            if (innerHeaderSize >= 32 && innerPos + 30 <= pkgEnd) {
              const c0 = buf[innerPos + 28];
              const c1 = buf[innerPos + 29];
              if (c0 >= 0x61 && c0 <= 0x7a && c1 >= 0x61 && c1 <= 0x7a) {
                lang = String.fromCharCode(c0, c1);
              }
            }
            const score = lang === 'ru' ? 4 : lang === '' ? 3 : lang === 'en' ? 2 : 1;

            const isSparse = (flags & 0x01) !== 0;
            const isOffset16 = (flags & 0x02) !== 0;
            const offsetsTableStart = innerPos + innerHeaderSize;
            const entriesDataBase = innerPos + entriesStart;
            const chunkEnd = innerPos + innerChunkSize;

            for (const entryIdx of wantedEntries) {
              let relOffset = -1;
              if (isSparse) {
                // Binary / linear search sparse entries: uint16 idx, uint16 offset/4
                for (let s = 0; s < entryCount; s++) {
                  const sp = offsetsTableStart + s * 4;
                  if (sp + 4 > chunkEnd) break;
                  if (buf.readUInt16LE(sp) === entryIdx) {
                    relOffset = buf.readUInt16LE(sp + 2) * 4;
                    break;
                  }
                }
              } else if (entryIdx < entryCount) {
                if (isOffset16) {
                  const op = offsetsTableStart + entryIdx * 2;
                  if (op + 2 <= chunkEnd) {
                    const rawOff = buf.readUInt16LE(op);
                    if (rawOff !== 0xffff) relOffset = rawOff * 4;
                  }
                } else {
                  const op = offsetsTableStart + entryIdx * 4;
                  if (op + 4 <= chunkEnd) {
                    const rawOff = buf.readUInt32LE(op);
                    if (rawOff !== 0xffffffff) relOffset = rawOff;
                  }
                }
              }

              if (relOffset < 0) continue;
              const entryPos = entriesDataBase + relOffset;
              if (entryPos + 8 > chunkEnd) continue;

              const entrySize = buf.readUInt16LE(entryPos);
              const entryFlags = buf.readUInt16LE(entryPos + 2);
              const isCompact = (entryFlags & 0x08) !== 0;
              const isComplex = (entryFlags & 0x01) !== 0;

              let valType = 0;
              let valData = 0;
              if (isCompact) {
                // ResTable_entry compact format (Android 14+): dataType in high byte of flags or size
                valType = (entrySize >>> 8) & 0xff;
                valData = buf.readUInt32LE(entryPos + 4);
              } else if (!isComplex && entryPos + entrySize + 8 <= chunkEnd) {
                const valPos = entryPos + entrySize;
                valType = buf.readUInt8(valPos + 3);
                valData = buf.readUInt32LE(valPos + 4);
              }

              if (valType === TYPE_STRING && valData < globalStrings.length) {
                const str = globalStrings[valData].trim();
                if (str) {
                  const fullId = ((pkgId & 0xff) << 24) | ((typeId & 0xff) << 16) | (entryIdx & 0xffff);
                  const prev = resolved.get(fullId);
                  if (!prev || score > prev.score) {
                    resolved.set(fullId, { value: str, score });
                  }
                }
              }
            }
          }
        }

        innerPos += innerChunkSize;
      }
    }

    pos += chunkSize;
  }

  const out = new Map<number, string>();
  for (const [k, v] of resolved.entries()) {
    out.set(k, v.value);
  }
  return out;
}

export function parseApkMetadata(filePath: string): ParsedApkMetadata {
  const empty: ParsedApkMetadata = {
    pkg: null,
    name: null,
    versionName: null,
    versionCode: null,
    minSdkVersion: null,
    targetSdkVersion: null,
  };

  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    fd = fs.openSync(filePath, 'r');

    const targets = new Set(['AndroidManifest.xml', 'resources.arsc']);
    const entries = readZipEntries(fd, stat.size, targets);
    const manifestEntry = entries.get('AndroidManifest.xml');
    if (!manifestEntry) return empty;

    const manifestBuf = extractZipEntry(fd, stat.size, manifestEntry, MAX_MANIFEST_BYTES);
    if (!manifestBuf) return empty;

    const raw = parseBinaryManifest(manifestBuf);

    const resIdsToLookup = new Set<number>();
    if (!raw.labelString && raw.labelResId) resIdsToLookup.add(raw.labelResId);
    if (!raw.versionName && raw.versionNameResId) resIdsToLookup.add(raw.versionNameResId);

    let arscMap = new Map<number, string>();
    if (resIdsToLookup.size > 0) {
      const arscEntry = entries.get('resources.arsc');
      if (arscEntry) {
        const arscBuf = extractZipEntry(fd, stat.size, arscEntry, MAX_ARSC_BYTES);
        if (arscBuf) {
          arscMap = resolveArscStrings(arscBuf, resIdsToLookup);
        }
      }
    }

    const resolvedName =
      raw.labelString ||
      (raw.labelResId ? arscMap.get(raw.labelResId) || null : null);
    const resolvedVersionName =
      raw.versionName ||
      (raw.versionNameResId ? arscMap.get(raw.versionNameResId) || null : null);

    return {
      pkg: raw.pkg,
      name: resolvedName,
      versionName: resolvedVersionName,
      versionCode: raw.versionCode,
      minSdkVersion: raw.minSdkVersion,
      targetSdkVersion: raw.targetSdkVersion,
    };
  } catch {
    return empty;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}
