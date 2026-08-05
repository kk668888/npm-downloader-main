import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { downloadTgzFile } from "./downloader.js";
import type { PackageUrlInfo } from "./types.js";

/**
 * downloadTgzFile 加固后的单元测试
 *
 * 覆盖：
 * 1. 正常下载：写出生成正确文件名（含 scope / 普通包）
 * 2. HTTP 404：抛出错误，且不留半成品文件
 * 3. 写入中途异常：try/finally 清理半成品文件（核心 bug 修复点）
 * 4. 超时：fetch 被超时 abort → 抛出 → 清理
 */
const makeUrlInfo = (
  overrides: Partial<PackageUrlInfo>
): PackageUrlInfo => ({
  name: "lodash",
  version: "4.17.21",
  url: "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz",
  ...overrides,
});

const makeResponse = (
  body: Buffer,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response => {
  const status = init.status ?? 200;
  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    ...init.headers,
  });
  // 用 ReadableStream 包装 Buffer
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(body);
      controller.close();
    },
  });
  return new Response(stream, { status, headers });
};

describe("downloadTgzFile", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "core-downloader-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("正常下载：普通包 → 写出 name-version.tgz", async () => {
    const payload = Buffer.from("hello-tarball");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        makeResponse(payload, {
          headers: { "Content-Length": String(payload.length) },
        })
      )
    );

    const urlInfo = makeUrlInfo({ name: "lodash", version: "4.17.21" });
    await downloadTgzFile(urlInfo, tempDir);

    const filePath = path.join(tempDir, "lodash-4.17.21.tgz");
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath)).toEqual(payload);
  });

  it("正常下载：scoped 包 → 写出 scope-name-version.tgz", async () => {
    const payload = Buffer.from("scoped-tarball");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        makeResponse(payload, {
          headers: { "Content-Length": String(payload.length) },
        })
      )
    );

    const urlInfo = makeUrlInfo({
      scope: "@types",
      name: "node",
      version: "20.1.0",
    });
    await downloadTgzFile(urlInfo, tempDir);

    const filePath = path.join(tempDir, "types-node-20.1.0.tgz");
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath)).toEqual(payload);
  });

  it("HTTP 404：抛出错误且不残留半成品文件", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => makeResponse(Buffer.from(""), { status: 404 }))
    );

    const urlInfo = makeUrlInfo({ name: "ghost-pkg", version: "0.0.1" });
    await expect(downloadTgzFile(urlInfo, tempDir)).rejects.toThrow(/404/);

    const filePath = path.join(tempDir, "ghost-pkg-0.0.1.tgz");
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it("写入中途抛错：清理半成品文件（核心 bug 修复验证）", async () => {
    // 构造一个会在消费 body 中途抛错的 Response
    const brokenStream = new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from("partial-data"));
        // 模拟流读取中途失败
        controller.error(new Error("connection reset mid-stream"));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(brokenStream, {
          status: 200,
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": "1024",
          },
        })
      )
    );

    const urlInfo = makeUrlInfo({ name: "flaky", version: "1.0.0" });
    await expect(downloadTgzFile(urlInfo, tempDir)).rejects.toThrow();

    // 关键断言：半成品文件必须被清理
    const filePath = path.join(tempDir, "flaky-1.0.0.tgz");
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it("fetch 超时（AbortError）：抛出且清理", async () => {
    // 用真实的 AbortSignal.timeout(1) 触发 abort
    const originalFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        // 使用传入的 signal 立即超时
        const signal = init?.signal;
        if (signal) {
          // 立即触发 abort（模拟超时）
          return new Promise<Response>((_resolve, reject) => {
            const e = new Error("The operation was aborted");
            e.name = "AbortError";
            // 下一 tick 抛出
            setTimeout(() => reject(e), 0);
          });
        }
        return originalFetch(_url, init);
      })
    );

    const urlInfo = makeUrlInfo({ name: "timeout-pkg", version: "2.0.0" });
    await expect(downloadTgzFile(urlInfo, tempDir)).rejects.toThrow();

    const filePath = path.join(tempDir, "timeout-pkg-2.0.0.tgz");
    expect(fs.existsSync(filePath)).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // 完整性校验路径（integrity）
  //
  // 这组用例保护 P0 加固点：下载完成后用 lockfile 的 `resolution.integrity`
  // （SRI 字符串，形如 `sha512-<base64>`）做流式 hash 校验，防止损坏 / 被篡改的
  // tgz 混入最终 ZIP。三个分支必须各自被覆盖，缺一就会留下安全回归窗口：
  //   1. payload 与 SRI 一致     → 校验通过，正常落盘
  //   2. payload 与 SRI 不一致   → 抛"完整性校验失败"并清理半成品（核心安全断言）
  //   3. 缺失 integrity 字段     → 兼容历史 lockfile，跳过校验、正常落盘
  // ---------------------------------------------------------------------------
  describe("完整性校验（integrity）", () => {
    /**
     * 工具：给定 payload 构造对应的合法 sha512 SRI 字符串。
     * 与 lockfile 中 `resolution.integrity` 同口径，确保测试用例使用的
     * integrity 在算法 / 编码上与生产数据完全一致。
     */
    const buildSha512Integrity = (payload: Buffer): string => {
      const digest = crypto.createHash("sha512").update(payload).digest("base64");
      return `sha512-${digest}`;
    };

    it("integrity 匹配：payload 与 sha512 SRI 一致 → 校验通过、文件落盘", async () => {
      // fetch 实际返回的字节流 = 用于计算 SRI 的内容（即"未被篡改"）
      const payload = Buffer.from("integrity-ok-tarball");
      const integrity = buildSha512Integrity(payload);

      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          makeResponse(payload, {
            headers: { "Content-Length": String(payload.length) },
          })
        )
      );

      const urlInfo = makeUrlInfo({ name: "safe", version: "1.0.0", integrity });
      // 校验通过时不应抛错
      await downloadTgzFile(urlInfo, tempDir);

      const filePath = path.join(tempDir, "safe-1.0.0.tgz");
      expect(fs.existsSync(filePath)).toBe(true);
      // 落盘内容必须与 fetch 返回的原始字节流完全一致
      expect(fs.readFileSync(filePath)).toEqual(payload);
    });

    it("integrity 篡改失败：实际 payload 与 SRI 差 1 字节 → 抛错并清理半成品", async () => {
      // lockfile 中声明的 integrity 对应 originalPayload（即"期望的真实包"）
      const originalPayload = Buffer.from("genuine-tarball-bytes");
      const integrity = buildSha512Integrity(originalPayload);

      // 但 fetch 实际返回的内容被篡改：最后 1 字节 's' → 'S'，
      // 这会令 sha512 digest 完全不同，模拟"中间人替换 / 镜像源返回损坏包"。
      const tamperedPayload = Buffer.from("genuine-tarball-byteS");

      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          makeResponse(tamperedPayload, {
            headers: { "Content-Length": String(tamperedPayload.length) },
          })
        )
      );

      const urlInfo = makeUrlInfo({ name: "tampered", version: "0.1.0", integrity });
      // 必须抛出"完整性校验失败"，错误信息沿用 downloader.ts 中的中文文案
      await expect(downloadTgzFile(urlInfo, tempDir)).rejects.toThrow(
        /完整性校验失败/
      );

      // 关键安全断言：半成品 tgz 必须被清理，避免不可信字节流混入最终 ZIP
      const filePath = path.join(tempDir, "tampered-0.1.0.tgz");
      expect(fs.existsSync(filePath)).toBe(false);
    });

    it("缺失 integrity：向后兼容，下载成功不抛错、文件正常落盘", async () => {
      const payload = Buffer.from("no-integrity-tarball");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          makeResponse(payload, {
            headers: { "Content-Length": String(payload.length) },
          })
        )
      );

      // 不传 integrity：模拟历史 lockfile / 异常 lockfile 缺少 resolution.integrity 的场景。
      // downloader.ts 必须保持向后兼容 —— 仅 warn 跳过校验，不阻断下载。
      const urlInfo = makeUrlInfo({ name: "legacy", version: "3.2.1" });
      await downloadTgzFile(urlInfo, tempDir);

      const filePath = path.join(tempDir, "legacy-3.2.1.tgz");
      expect(fs.existsSync(filePath)).toBe(true);
      expect(fs.readFileSync(filePath)).toEqual(payload);
    });
  });
});
