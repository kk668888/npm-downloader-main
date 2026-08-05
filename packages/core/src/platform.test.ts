/**
 * platform.ts 纯函数单元测试。
 *
 * 覆盖矩阵:
 *   - matchesPlatform: 缺失 / 空 / 白名单命中 / 白名单未命中 / 黑名单命中 /
 *                      黑名单未命中 / 全负 / 白+黑混合 / 脏数据
 *   - detectCurrentPlatform: os / cpu 反射 process 全局;
 *                      非 linux → libc undefined;linux 默认 glibc;
 *                      NPM_DOWNLOADER_LIBC 环境变量覆盖
 *   - matchesCurrentPlatform: 空 manifest 通过 / 默认 detect / 注入 linux+x64+glibc
 *                      在不同 manifest 下的判定 / 非 linux 跳过 libc 维度
 *
 * 注:对 detectCurrentPlatform 的"切换 process.platform"测试用 Object.defineProperty
 * 临时覆盖(try/finally 保证恢复),避免污染后续用例。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detectCurrentPlatform,
  matchesCurrentPlatform,
  matchesPlatform,
} from "./platform.js";
import type { CurrentPlatform } from "./platform.js";

// ---------------------------------------------------------------------------
// matchesPlatform
// ---------------------------------------------------------------------------

describe("matchesPlatform", () => {
  it("values 缺失 → 通过(无限制)", () => {
    expect(matchesPlatform(undefined, "win32")).toBe(true);
  });

  it("values 空数组 → 通过(无限制)", () => {
    expect(matchesPlatform([], "win32")).toBe(true);
  });

  it("白名单命中 → 通过", () => {
    expect(matchesPlatform(["win32"], "win32")).toBe(true);
    expect(matchesPlatform(["win32", "linux"], "linux")).toBe(true);
  });

  it("白名单未命中 → 否决", () => {
    expect(matchesPlatform(["win32"], "linux")).toBe(false);
    expect(matchesPlatform(["win32", "darwin"], "linux")).toBe(false);
  });

  it("黑名单命中 → 否决", () => {
    expect(matchesPlatform(["!win32"], "win32")).toBe(false);
  });

  it("黑名单未命中 → 通过", () => {
    expect(matchesPlatform(["!win32"], "linux")).toBe(true);
  });

  it("全负(仅黑名单)→ 未被否决即通过", () => {
    expect(matchesPlatform(["!win32", "!darwin"], "linux")).toBe(true);
  });

  it("白名单 + 黑名单混合:命中白名单且不在黑名单 → 通过", () => {
    expect(matchesPlatform(["linux", "!win32"], "linux")).toBe(true);
  });

  it("白名单 + 黑名单混合:不在白名单 → 否决(即便不在黑名单)", () => {
    // darwin 不在白名单,也不在黑名单 → 由于存在白名单,需命中白名单,故否决
    expect(matchesPlatform(["linux", "!win32"], "darwin")).toBe(false);
  });

  it("白名单 + 黑名单混合:在黑名单 → 立即否决(即便也在白名单)", () => {
    // win32 同时在白名单和黑名单 → 黑名单优先,否决
    expect(matchesPlatform(["win32", "!win32"], "win32")).toBe(false);
  });

  it("跳过非 string / 空串脏数据条目(防御性,不崩)", () => {
    // npm 实际不会产出非 string 条目,但保证脏数据不会让函数崩或误判
    const dirty = ["win32", "", "!linux"] as readonly string[];
    expect(matchesPlatform(dirty, "win32")).toBe(true);
    expect(matchesPlatform(dirty, "linux")).toBe(false);
    expect(matchesPlatform(dirty, "darwin")).toBe(false); // 在白名单外
  });
});

// ---------------------------------------------------------------------------
// detectCurrentPlatform
// ---------------------------------------------------------------------------

describe("detectCurrentPlatform", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("返回 process.platform / process.arch,libc 字段始终存在", () => {
    const p = detectCurrentPlatform();
    expect(p.os).toBe(process.platform);
    expect(p.cpu).toBe(process.arch);
    // libc 字段必须存在(可能是 string 或 undefined,但 key 一定要有)
    expect(Object.prototype.hasOwnProperty.call(p, "libc")).toBe(true);
  });

  it("非 linux 平台 → libc 为 undefined", () => {
    const original = process.platform;
    try {
      Object.defineProperty(process, "platform", {
        value: "win32",
        configurable: true,
      });
      const p = detectCurrentPlatform();
      expect(p.os).toBe("win32");
      expect(p.libc).toBeUndefined();
    } finally {
      Object.defineProperty(process, "platform", {
        value: original,
        configurable: true,
      });
    }
  });

  it("linux 平台默认 libc = glibc(环境变量为空时回退)", () => {
    const original = process.platform;
    try {
      Object.defineProperty(process, "platform", {
        value: "linux",
        configurable: true,
      });
      // 空串视为未设置,应回退到默认 glibc
      vi.stubEnv("NPM_DOWNLOADER_LIBC", "");
      const p = detectCurrentPlatform();
      expect(p.libc).toBe("glibc");
    } finally {
      Object.defineProperty(process, "platform", {
        value: original,
        configurable: true,
      });
    }
  });

  it("linux 平台支持 NPM_DOWNLOADER_LIBC 覆盖(如 musl / Alpine)", () => {
    const original = process.platform;
    try {
      Object.defineProperty(process, "platform", {
        value: "linux",
        configurable: true,
      });
      vi.stubEnv("NPM_DOWNLOADER_LIBC", "musl");
      const p = detectCurrentPlatform();
      expect(p.libc).toBe("musl");
    } finally {
      Object.defineProperty(process, "platform", {
        value: original,
        configurable: true,
      });
    }
  });
});

// ---------------------------------------------------------------------------
// matchesCurrentPlatform
// ---------------------------------------------------------------------------

describe("matchesCurrentPlatform", () => {
  it("空 manifest(无字段)→ 通过(无任何限制)", () => {
    expect(matchesCurrentPlatform({})).toBe(true);
  });

  it("默认使用 detectCurrentPlatform:仅当前环境 os/cpu 匹配的 manifest → 通过", () => {
    const detected = detectCurrentPlatform();
    expect(
      matchesCurrentPlatform({ os: [detected.os], cpu: [detected.cpu] })
    ).toBe(true);
  });

  it("默认使用 detectCurrentPlatform:os 与当前环境不同 → 否决", () => {
    const detected = detectCurrentPlatform();
    const other = detected.os === "linux" ? "win32" : "linux";
    expect(matchesCurrentPlatform({ os: [other] })).toBe(false);
  });

  it("注入 linux+x64+glibc:全部命中 → 通过", () => {
    const linux: CurrentPlatform = { os: "linux", cpu: "x64", libc: "glibc" };
    expect(
      matchesCurrentPlatform(
        { os: ["linux"], cpu: ["x64"], libc: ["glibc"] },
        linux
      )
    ).toBe(true);
  });

  it("注入 linux+x64+glibc:os 不匹配 → 否决", () => {
    const linux: CurrentPlatform = { os: "linux", cpu: "x64", libc: "glibc" };
    expect(
      matchesCurrentPlatform({ os: ["win32"], cpu: ["x64"] }, linux)
    ).toBe(false);
  });

  it("注入 linux+x64+glibc:cpu 不匹配 → 否决", () => {
    const linux: CurrentPlatform = { os: "linux", cpu: "x64", libc: "glibc" };
    expect(
      matchesCurrentPlatform({ os: ["linux"], cpu: ["arm64"] }, linux)
    ).toBe(false);
  });

  it("注入 linux+x64+glibc:libc 不匹配(musl-only 包)→ 否决", () => {
    const linux: CurrentPlatform = { os: "linux", cpu: "x64", libc: "glibc" };
    expect(
      matchesCurrentPlatform(
        { os: ["linux"], cpu: ["x64"], libc: ["musl"] },
        linux
      )
    ).toBe(false);
  });

  it("注入 linux+x64+glibc:libc 黑名单排除 glibc → 否决", () => {
    const linux: CurrentPlatform = { os: "linux", cpu: "x64", libc: "glibc" };
    expect(
      matchesCurrentPlatform(
        { os: ["linux"], cpu: ["x64"], libc: ["!glibc"] },
        linux
      )
    ).toBe(false);
  });

  it("注入 linux+x64+glibc:libc 黑名单排除 musl → 通过", () => {
    const linux: CurrentPlatform = { os: "linux", cpu: "x64", libc: "glibc" };
    expect(
      matchesCurrentPlatform(
        { os: ["linux"], cpu: ["x64"], libc: ["!musl"] },
        linux
      )
    ).toBe(true);
  });

  it("注入 win32+x64+undefined:non-linux 跳过 libc 维度(即便 manifest 声明 libc 限制)", () => {
    // 即使 manifest 声明了 libc 限制,win32 上 libc 维度不参与
    const win: CurrentPlatform = { os: "win32", cpu: "x64", libc: undefined };
    expect(
      matchesCurrentPlatform(
        { os: ["win32"], cpu: ["x64"], libc: ["glibc"] },
        win
      )
    ).toBe(true);
    // 同样,libc 黑名单在 win32 上也不生效
    expect(
      matchesCurrentPlatform(
        { os: ["win32"], cpu: ["x64"], libc: ["!glibc"] },
        win
      )
    ).toBe(true);
  });

  it("注入 win32+x64+undefined:os 不匹配仍能否决(libc 跳过不影响其他维度)", () => {
    const win: CurrentPlatform = { os: "win32", cpu: "x64", libc: undefined };
    expect(matchesCurrentPlatform({ os: ["linux"] }, win)).toBe(false);
    expect(matchesCurrentPlatform({ cpu: ["arm64"] }, win)).toBe(false);
  });

  it("典型场景:linux-only 包在 win32 上被否决(esbuild/linux-x64)", () => {
    const win: CurrentPlatform = { os: "win32", cpu: "x64", libc: undefined };
    expect(
      matchesCurrentPlatform(
        { os: ["linux"], cpu: ["x64"], libc: ["glibc"] },
        win
      )
    ).toBe(false);
  });

  it("典型场景:win32-only 包在 win32 上通过(esbuild/win32-x64)", () => {
    const win: CurrentPlatform = { os: "win32", cpu: "x64", libc: undefined };
    expect(
      matchesCurrentPlatform({ os: ["win32"], cpu: ["x64"] }, win)
    ).toBe(true);
  });
});
