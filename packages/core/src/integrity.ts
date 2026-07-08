/**
 * 完整性校验（SRI, Subresource Integrity）核心纯函数。
 *
 * 来源场景：pnpm-lock.yaml 的 `packages[*].resolution.integrity` 字段，
 * 形如 `sha512-v2kDEe57lecTulaDIuNTPy3Ry4gLGJ6Z1O3vE1krgXZNrsQ+LFTGHVxVjcXPs17LhbZVGedAJv8XZ1tvj5FvA==`。
 *
 * 设计目标：
 *   1. **纯函数**：所有公共函数都是 `(input) => output`，无副作用、无 IO、不依赖全局状态，
 *      便于单测覆盖（integrity.test.ts）。
 *   2. **安全**：digest 比对一律走 `crypto.timingSafeEqual`（常量时间比较），
 *      防止攻击者通过响应时间差异逐字节猜测 digest（timing attack）。
 *   3. **绝不静默通过**：SRI 格式非法、算法不支持时直接抛错，避免“看起来校验过实则没校验”。
 *   4. **零隐式 any**：所有公共函数签名严格 TS，参数/返回值类型完整标注。
 */

import crypto from "crypto";

/**
 * SRI 字符串解析结果。
 *
 * @property algo   哈希算法名（如 "sha512"、"sha256"），来自 SRI 字符串连字符前的部分。
 * @property digest 与算法对应的二进制 digest（base64 解码后的 Buffer），
 *                  长度由算法决定（sha512 = 64 字节，sha256 = 32 字节）。
 */
export interface ParsedIntegrity {
  algo: string;
  digest: Buffer;
}

/**
 * 解析 SRI 完整性字符串。
 *
 * 期望格式：`<algo>-<base64-digest>`，其中：
 *   - algo 仅允许小写字母与数字（如 sha512 / sha256），防 SRI 跨算法注入歧义；
 *   - digest 必须是合法 base64，且能往返编码（解码后 re-encode 必须等于原文），
 *     以把“脏字符被静默丢弃”的隐患在解析阶段就暴露出来。
 *
 * 注意：本函数只校验 SRI 字符串的**语法**，不验证算法是否被 Node crypto 支持。
 * 算法支持性由 `verifyIntegrity` / 下载侧在 `createHash(algo)` 时自然抛错。
 * 这样划分让纯解析逻辑更易复用与单测。
 *
 * @param integrity 来自 lockfile `resolution.integrity` 的 SRI 字符串
 * @returns 解析出的 `{ algo, digest }`
 * @throws 空字符串 / 缺失连字符 / 算法名非法 / base64 往返校验失败 时抛出
 */
export function parseIntegrity(integrity: string): ParsedIntegrity {
  // —— 基本入参校验（防御性，杜绝隐式 any / null / undefined 进入后续逻辑）——
  if (typeof integrity !== "string" || integrity.length === 0) {
    throw new Error("integrity 字符串为空，无法解析");
  }

  // —— 拆分 algo 与 digest：连字符必须在中间位置（前后都需有内容）——
  const dashIndex = integrity.indexOf("-");
  if (dashIndex <= 0 || dashIndex === integrity.length - 1) {
    throw new Error(
      `integrity 格式非法（期望 "<algo>-<base64-digest>"）: ${integrity}`
    );
  }

  const algo = integrity.slice(0, dashIndex);
  // 算法名仅允许小写字母 / 数字（npm 实际产出的 sha512 / sha256 等都符合该规则）
  if (!/^[a-z0-9]+$/.test(algo)) {
    throw new Error(`integrity 算法名非法: ${algo}`);
  }

  const digestB64 = integrity.slice(dashIndex + 1);

  // —— base64 解码（Buffer.from 不会因非法字符抛错，但会静默跳过脏字符产生脏数据）——
  // 因此做一次严格往返校验：解码后再 base64 编码必须得到原字符串，
  // 否则视为非法（让"看起来能解码但实际丢字节"的情况在解析阶段就暴露）。
  const decoded = Buffer.from(digestB64, "base64");
  if (decoded.length === 0 || decoded.toString("base64") !== digestB64) {
    throw new Error(`integrity base64 digest 非法: ${digestB64}`);
  }

  // 不可变：返回全新对象，调用方可安全持有 / 传递
  return { algo, digest: decoded };
}

/**
 * 用 timing-safe 方式比对两个等长 Buffer 是否相等。
 *
 * `crypto.timingSafeEqual` 要求两 Buffer 等长，否则抛错（而不是返回 false）。
 * 本函数把“长度不等”的语义统一归到“不匹配”返回 false，
 * 让上层只需处理 boolean 结果，不必额外 try/catch。
 *
 * @param actual   实际计算出的 digest
 * @param expected 来自 SRI 的期望 digest
 * @returns true 表示字节级相等；false 表示长度不等或字节不同
 */
function safeDigestEqual(actual: Buffer, expected: Buffer): boolean {
  // 长度不等直接返回 false，避免 timingSafeEqual 抛错打断控制流
  if (actual.length !== expected.length) {
    return false;
  }
  // 等长：timingSafeEqual 在常量时间内逐字节比较，返回 boolean
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * 校验一段**完整 raw buffer** 的 digest 是否与 SRI 字符串匹配。
 *
 * 工作流程：
 *   1. 解析 SRI 字符串得到 algo + expected digest；
 *   2. 用 algo 创建 hash，对整个 buffer 计算实际 digest；
 *   3. 用 `safeDigestEqual` 做 timing-safe 比对。
 *
 * 适用场景：
 *   - 一次性把 tgz 读进内存后校验（小文件、单测）；
 *   - 不适用于流式下载（流式请用 `compareDigest` 配合流式 hash，避免重复计算）。
 *
 * 安全约束：
 *   - 未知 / 不支持的算法（如 FIPS 模式下的 md5）→ `createHash` 抛错，**绝不静默 true**；
 *   - digest 不匹配 → 返回 false（由上层决定抛错 / 重试）；
 *   - SRI 格式非法 → 抛错（透传自 parseIntegrity）。
 *
 * @param buffer    待校验的完整 raw 内容（如整个 tgz 字节流）
 * @param integrity SRI 完整性字符串，如 `sha512-<base64>`
 * @returns true 表示内容真实匹配；false 表示 digest 不匹配
 * @throws SRI 格式非法 / 算法不支持 时抛出
 */
export function verifyIntegrity(buffer: Buffer, integrity: string): boolean {
  const { algo, digest: expected } = parseIntegrity(integrity);

  // createHash 在算法未知 / 当前运行时禁用（如 FIPS）时抛错 —— 这是期望行为，
  // 让上层明确感知“算法不可用”，而不是静默通过。
  const hash = crypto.createHash(algo);
  hash.update(buffer);
  const actual = hash.digest();

  return safeDigestEqual(actual, expected);
}

/**
 * 用**已计算好的 digest** 与 SRI 字符串做 timing-safe 比对。
 *
 * 适用场景：流式下载场景下，hash 已在下载过程中通过 `hash.update(chunk)` 累加完成，
 * 调用方持有 `hash.digest()` 的结果，希望避免再次 hash 整个 buffer。
 *
 * 与 `verifyIntegrity` 的区别：
 *   - verifyIntegrity 接受 raw buffer，内部做 hash 计算；
 *   - compareDigest 接受**已计算好的 digest**，只做比对（不重复计算 hash）。
 *
 * 安全约束（与 verifyIntegrity 一致）：
 *   - SRI 格式非法 → 抛错；
 *   - 长度不等 / 字节不同 → 返回 false。
 *
 * @param actualDigest 已计算好的 digest（如 sha512 流式 hash 的 `hash.digest()` 结果）
 * @param integrity    SRI 完整性字符串
 * @returns true 表示匹配；false 表示 digest 不匹配
 * @throws SRI 格式非法时抛出
 */
export function compareDigest(actualDigest: Buffer, integrity: string): boolean {
  const { digest: expected } = parseIntegrity(integrity);
  return safeDigestEqual(actualDigest, expected);
}
