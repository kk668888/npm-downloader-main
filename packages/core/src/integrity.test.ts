/**
 * integrity.ts 纯函数单元测试。
 *
 * 覆盖矩阵：
 *   - parseIntegrity：合法解析 / 空字符串 / 缺连字符 / 算法名大写 / 算法名特殊字符 /
 *                     非法 base64 digest
 *   - verifyIntegrity：内容正确通过 / 改 1 字节失败 / 未知算法抛错 / 格式非法抛错
 *   - compareDigest：流式 digest 正确通过 / 长度不等返回 false（不抛错）
 */

import { describe, expect, it } from "vitest";
import crypto from "crypto";
import {
  compareDigest,
  parseIntegrity,
  verifyIntegrity,
} from "./integrity.js";

/**
 * 工具：用给定算法计算 content 的 base64 digest，拼成 `<algo>-<base64>` SRI 字符串。
 * 用于测试中构造“真实可校验通过”的 integrity 字段。
 */
const buildIntegrity = (algo: string, content: Buffer): string => {
  const digest = crypto.createHash(algo).update(content).digest("base64");
  return `${algo}-${digest}`;
};

// ---------------------------------------------------------------------------
// parseIntegrity
// ---------------------------------------------------------------------------

describe("parseIntegrity", () => {
  it("合法 sha512 字符串 → 解析出 algo + 二进制 digest", () => {
    const content = Buffer.from("hello npm-downloader");
    const integrity = buildIntegrity("sha512", content);

    const parsed = parseIntegrity(integrity);

    expect(parsed.algo).toBe("sha512");
    // digest 应能 base64 编码回原始 base64 字符串
    expect(parsed.digest.toString("base64")).toBe(
      crypto.createHash("sha512").update(content).digest("base64")
    );
  });

  it("合法 sha256 字符串 → algo 为 sha256，digest 长度 32 字节", () => {
    const content = Buffer.from("short");
    const integrity = buildIntegrity("sha256", content);

    const parsed = parseIntegrity(integrity);

    expect(parsed.algo).toBe("sha256");
    expect(parsed.digest.length).toBe(32);
  });

  it("空字符串 → 抛错", () => {
    expect(() => parseIntegrity("")).toThrow(/为空/);
  });

  it("缺失连字符 → 抛错", () => {
    expect(() => parseIntegrity("sha512abc")).toThrow(/格式非法/);
  });

  it("连字符在最前（无 algo）→ 抛错", () => {
    expect(() => parseIntegrity("-abc==")).toThrow(/格式非法|算法名非法/);
  });

  it("连字符在最后（无 digest）→ 抛错", () => {
    expect(() => parseIntegrity("sha512-")).toThrow(/格式非法|非法/);
  });

  it("算法名含大写字母 → 抛错（防 SRI 算法名歧义）", () => {
    // SRI 标准要求算法名小写；混入大写必须拒绝，避免 SHA512 / sha512 被视为不同算法
    expect(() => parseIntegrity("SHA512-abc==")).toThrow(/算法名非法/);
  });

  it("算法名含特殊字符 → 抛错", () => {
    // 第一个连字符之前的部分必须只含小写字母/数字；
    // 这里 "sh@512" 含 @ 特殊字符，必须在算法名校验阶段被拒绝。
    expect(() => parseIntegrity("sh@512-abc==")).toThrow(/算法名非法/);
  });

  it("base64 digest 含非法字符（无法往返）→ 抛错", () => {
    // @@@ 不是合法 base64，往返编码必然失配
    expect(() => parseIntegrity("sha512-@@@@invalid@@@@")).toThrow(/非法/);
  });

  it("不可变：返回新对象，修改返回值不影响再次解析", () => {
    const integrity = buildIntegrity("sha512", Buffer.from("x"));
    const a = parseIntegrity(integrity);
    const b = parseIntegrity(integrity);
    // 不同对象实例（虽然内容相同）
    expect(a).not.toBe(b);
    expect(a.digest).not.toBe(b.digest);
    // 但 base64 字符串一致
    expect(a.digest.toString("base64")).toBe(b.digest.toString("base64"));
  });
});

// ---------------------------------------------------------------------------
// verifyIntegrity
// ---------------------------------------------------------------------------

describe("verifyIntegrity", () => {
  it("内容未被篡改 → 校验通过（返回 true）", () => {
    const content = Buffer.from("original-tarball-content");
    const integrity = buildIntegrity("sha512", content);

    expect(verifyIntegrity(content, integrity)).toBe(true);
  });

  it("内容被改 1 字节 → 校验失败（返回 false，不抛错）", () => {
    const original = Buffer.from("some-tarball-payload");
    // 改最后 1 字节（'d' → 'E'）构造篡改场景
    const tampered = Buffer.from("some-tarball-payloaE");
    const integrity = buildIntegrity("sha512", original);

    expect(verifyIntegrity(tampered, integrity)).toBe(false);
  });

  it("改中间任意字节也失败（防止局部篡改）", () => {
    const original = Buffer.from("abcdefghijklmnop");
    const tampered = Buffer.from("abXdefghijklmnop"); // 第 3 字节被改
    const integrity = buildIntegrity("sha512", original);

    expect(verifyIntegrity(tampered, integrity)).toBe(false);
  });

  it("未知算法 → 抛错（不静默通过）", () => {
    const content = Buffer.from("payload");
    // 构造一个 base64 合法、但算法名不存在的 SRI；createHash 应抛错
    const fakeDigest = crypto.randomBytes(64).toString("base64");
    const integrity = `notarealalgo-${fakeDigest}`;

    expect(() => verifyIntegrity(content, integrity)).toThrow();
  });

  it("integrity 格式非法（空字符串）→ 抛错", () => {
    const content = Buffer.from("payload");
    expect(() => verifyIntegrity(content, "")).toThrow(/为空|格式非法/);
  });

  it("integrity 格式非法（无连字符）→ 抛错", () => {
    const content = Buffer.from("payload");
    expect(() => verifyIntegrity(content, "no-dash-here")).toThrow();
  });

  it("sha256 内容也支持（验证算法自适应）", () => {
    const content = Buffer.from("sha256-target-content");
    const integrity = buildIntegrity("sha256", content);

    expect(verifyIntegrity(content, integrity)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// compareDigest
// ---------------------------------------------------------------------------

describe("compareDigest", () => {
  it("流式 sha512 digest 与对应 SRI 匹配 → 返回 true", () => {
    const content = Buffer.from("streamed-content-for-hash");
    const integrity = buildIntegrity("sha512", content);
    // 模拟流式 hash 累加完成后的 digest（下载侧场景）
    const actual = crypto.createHash("sha512").update(content).digest();

    expect(compareDigest(actual, integrity)).toBe(true);
  });

  it("digest 长度不等 → 返回 false（不抛 timingSafeEqual 错误）", () => {
    // actual 是 sha512 digest（64 字节），expected 来自 sha256（32 字节）
    const content = Buffer.from("x");
    const actual = crypto.createHash("sha512").update(content).digest();
    const sha256Integrity = buildIntegrity("sha256", content);

    // 关键：长度不等时 timingSafeEqual 本会抛错，compareDigest 必须吞掉并返回 false
    expect(compareDigest(actual, sha256Integrity)).toBe(false);
  });

  it("digest 字节不同 → 返回 false", () => {
    const content = Buffer.from("aaa");
    const integrity = buildIntegrity("sha512", content);
    // 把一个错误字节序列当作 actual（长度对，内容错）
    const wrongActual = crypto.randomBytes(64);

    expect(compareDigest(wrongActual, integrity)).toBe(false);
  });

  it("SRI 格式非法 → 抛错（与 verifyIntegrity 行为一致）", () => {
    const actual = crypto.randomBytes(64);
    expect(() => compareDigest(actual, "")).toThrow();
    expect(() => compareDigest(actual, "bad-format")).toThrow();
  });
});
