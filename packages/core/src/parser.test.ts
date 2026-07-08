import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseLockFile, resolvePackageUrl } from "./parser.js";
import type { PackageInfo } from "./types.js";

// 把 @pnpm/lockfile-file 整体 mock 掉，避免真实读盘
vi.mock("@pnpm/lockfile-file", () => ({
  readWantedLockfile: vi.fn(),
}));

import { readWantedLockfile } from "@pnpm/lockfile-file";

describe("parseLockFile", () => {
  let tempDir: string;

  beforeEach(() => {
    // 每个用例独立临时目录，写入一个最小合法的 pnpm-lock.yaml 占位文件
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "core-parser-"));
    fs.writeFileSync(path.join(tempDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    vi.resetAllMocks();
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("优先按 lockfile 已解析结果提取包，包含 snapshots 中的 peer 解析实例", async () => {
    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "main@1.0.0": {},
      },
      snapshots: {
        "main@1.0.0(peer-a@2.0.0)": {
          transitivePeerDependencies: ["peer-a"],
        },
        "peer-a@2.0.0": {},
      },
    } as never);

    const result = await parseLockFile(tempDir);

    // 这里用 toMatchObject 而非 toEqual，避免新增加的 tarball 字段（undefined）破坏断言
    expect(result?.packages).toMatchObject([
      { name: "main", version: "1.0.0" },
      { name: "peer-a", version: "2.0.0" },
    ]);
  });

  it("当 packages 段 resolution 含 tarball 时，应将其原样透传到解析结果", async () => {
    // 模拟镜像源场景：tarball 指向 npmmirror，而不是官方 registry
    const mirrorTarball =
      "https://registry.npmmirror.com/lodash/-/lodash-4.17.21.tgz";

    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "lodash@4.17.21": {
          resolution: {
            integrity: "sha512-v2kDEe57lecTulaDIuNTPy3Ry4gLGJ6Z1O3vE1krgXZNrsQ+LFTGHVxVjcXPs17LhbZVGedAJv8XZ1tvj5FvA==",
            tarball: mirrorTarball,
          },
        },
      },
    } as never);

    const result = await parseLockFile(tempDir);

    expect(result?.packages).toHaveLength(1);
    // 不可变：返回的对象应包含原 tarball 字段
    expect(result?.packages[0]).toMatchObject({
      name: "lodash",
      version: "4.17.21",
      tarball: mirrorTarball,
    });
  });

  it("当 resolution 缺失（或无 tarball 字段）时，解析结果的 tarball 应为 undefined", async () => {
    // 仅 integrity、无 tarball；以及完全空 resolution 两种情况
    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "lodash@4.17.21": {
          resolution: {
            integrity: "sha512-abc",
          },
        },
      },
    } as never);

    const result = await parseLockFile(tempDir);

    expect(result?.packages).toHaveLength(1);
    expect(result?.packages[0]).toMatchObject({
      name: "lodash",
      version: "4.17.21",
    });
    // 显式断言 tarball 为 undefined（fallback 由消费侧 resolvePackageUrl 处理）
    expect(result?.packages[0]?.tarball).toBeUndefined();
  });

  it("patchedDependencies 场景下 key 带 (patch_hash=...) 后缀时，应通过前缀回退命中 tarball", async () => {
    // 模拟 pnpm 打补丁后的 lockfile：packages 段的 key 形如 `lodash@4.17.21(patch_hash=abc)`，
    // 而解析侧生成的 resolutionKey 是纯净 `lodash@4.17.21`，精确查找会失配。
    // 期望：通过 `${resolutionKey}(` 前缀回退，正确取到镜像源 tarball，
    //      而非静默降级为 undefined（会回退到官方 registry 硬拼）。
    const patchedTarball =
      "https://registry.npmmirror.com/lodash/-/lodash-4.17.21.tgz";

    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "lodash@4.17.21(patch_hash=abc)": {
          resolution: {
            tarball: patchedTarball,
          },
        },
      },
    } as never);

    const result = await parseLockFile(tempDir);

    expect(result?.packages).toHaveLength(1);
    // 关键断言：tarball 命中补丁条目的镜像地址，而不是 undefined
    expect(result?.packages[0]).toMatchObject({
      name: "lodash",
      version: "4.17.21",
      tarball: patchedTarball,
    });
    expect(result?.packages[0]?.tarball).toBe(patchedTarball);
  });

  it("当 resolution 含 integrity 时，应将其原样透传到 packages[].integrity", async () => {
    // 场景：lockfile 的 resolution 同时含 integrity + tarball（pnpm 标准格式）。
    // 期望：两者都被透传到 PackageInfo，下载侧据此校验内容完整性。
    const integrity =
      "sha512-v2kDEe57lecTulaDIuNTPy3Ry4gLGJ6Z1O3vE1krgXZNrsQ+LFTGHVxVjcXPs17LhbZVGedAJv8XZ1tvj5FvA==";
    const tarball = "https://registry.npmmirror.com/lodash/-/lodash-4.17.21.tgz";

    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "lodash@4.17.21": {
          resolution: {
            integrity,
            tarball,
          },
        },
      },
    } as never);

    const result = await parseLockFile(tempDir);

    expect(result?.packages).toHaveLength(1);
    // integrity 与 tarball 都应被透传
    expect(result?.packages[0]?.integrity).toBe(integrity);
    expect(result?.packages[0]?.tarball).toBe(tarball);
  });

  it("patchedDependencies 场景下 key 带 (patch_hash=...) 后缀时，也应通过前缀回退命中 integrity", async () => {
    // 关键边界：补丁包的 integrity 必须能取到（否则 patch 后的 tgz 无校验依据）。
    // 复用与 tarball 完全一致的 getPackageMeta 前缀回退口径。
    const integrity =
      "sha512-patchedIntegrityValueBase64EncodedForValidationPurposesOnly==";

    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "lodash@4.17.21(patch_hash=abc)": {
          resolution: {
            integrity,
          },
        },
      },
    } as never);

    const result = await parseLockFile(tempDir);

    expect(result?.packages).toHaveLength(1);
    // 关键断言：通过补丁前缀回退命中 integrity
    expect(result?.packages[0]?.integrity).toBe(integrity);
  });

  it("resolution 缺失 integrity 时，packages[].integrity 应为 undefined（向后兼容）", async () => {
    // 老版本 lockfile 或非 registry 源可能没有 integrity 字段，
    // 解析结果中的 integrity 应为 undefined（由下载侧 warn 跳过校验）。
    const tarball = "https://registry.npmmirror.com/lodash/-/lodash-4.17.21.tgz";

    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "lodash@4.17.21": {
          resolution: {
            tarball,
          },
        },
      },
    } as never);

    const result = await parseLockFile(tempDir);

    expect(result?.packages).toHaveLength(1);
    expect(result?.packages[0]?.integrity).toBeUndefined();
  });

  // —— P2：os / cpu / libc 平台字段提取（用于平台过滤）——
  it("当 packages 段顶层含 os / cpu / libc 时，应原样透传到 PackageInfo", async () => {
    // 场景：平台专属原生包（典型如 @esbuild/win32-x64、lightningcss-linux-x64-gnu）
    // 在 pnpm-lock.yaml 的 packages 段顶层声明 os / cpu / libc，用于平台过滤。
    // 期望：三个字段都被透传到 PackageInfo，供 server 侧 matchesCurrentPlatform 判定。
    // 注意：@esbuild/win32-x64 是 scoped 包，parsePackage 会拆成 scope=@esbuild + name=win32-x64，
    // 因此查找时按 scope+name 匹配（与其他 scoped 包用例一致）。
    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "@esbuild/win32-x64@0.21.5": {
          resolution: {
            integrity: "sha512-abc",
          },
          os: ["win32"],
          cpu: ["x64"],
        },
        "lightningcss-linux-x64-gnu@1.21.0": {
          resolution: {
            integrity: "sha512-def",
          },
          os: ["linux"],
          cpu: ["x64"],
          libc: ["glibc"],
        },
      },
    } as never);

    const result = await parseLockFile(tempDir);

    expect(result?.packages).toHaveLength(2);

    // @esbuild/win32-x64：scoped 包，scope=@esbuild, name=win32-x64
    const esbuild = result?.packages.find(
      (p) => p.scope === "@esbuild" && p.name === "win32-x64"
    );
    expect(esbuild).toBeDefined();
    expect(esbuild?.os).toEqual(["win32"]);
    expect(esbuild?.cpu).toEqual(["x64"]);
    // 仅声明 os+cpu 时 libc 应为 undefined
    expect(esbuild?.libc).toBeUndefined();

    // lightningcss-linux-x64-gnu：普通包，name 含连字符
    const lightningcss = result?.packages.find(
      (p) => p.name === "lightningcss-linux-x64-gnu"
    );
    expect(lightningcss).toBeDefined();
    expect(lightningcss?.os).toEqual(["linux"]);
    expect(lightningcss?.cpu).toEqual(["x64"]);
    expect(lightningcss?.libc).toEqual(["glibc"]);
  });

  it("当 packages 段不含 os / cpu / libc 时（通用包），PackageInfo 这三个字段应为 undefined", async () => {
    // 通用包（纯 JS 包，如 lodash）没有 os / cpu / libc 限制，
    // 平台过滤时 matchesCurrentPlatform 一律返回 true（保留）。
    // 期望：三个字段都不附加（undefined），保持向后兼容。
    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "lodash@4.17.21": {
          resolution: {
            integrity: "sha512-xyz",
          },
        },
      },
    } as never);

    const result = await parseLockFile(tempDir);

    expect(result?.packages).toHaveLength(1);
    expect(result?.packages[0]?.os).toBeUndefined();
    expect(result?.packages[0]?.cpu).toBeUndefined();
    expect(result?.packages[0]?.libc).toBeUndefined();
  });

  it("patchedDependencies 场景下 key 带 (patch_hash=...) 后缀时，也应通过前缀回退命中 os / cpu / libc", async () => {
    // 关键边界：补丁后的原生包（罕见但合法）也必须能取到平台字段，
    // 否则平台过滤会误判为"通用包"而保留，或在 allPlatforms=false 时漏过滤。
    // 复用与 tarball / integrity 完全一致的 getPackageMeta 前缀回退口径。
    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "@esbuild/win32-x64@0.21.5(patch_hash=abc)": {
          resolution: {
            integrity: "sha512-patched",
          },
          os: ["win32"],
          cpu: ["x64"],
        },
      },
    } as never);

    const result = await parseLockFile(tempDir);

    expect(result?.packages).toHaveLength(1);
    // 关键断言：通过补丁前缀回退命中 os / cpu
    expect(result?.packages[0]?.os).toEqual(["win32"]);
    expect(result?.packages[0]?.cpu).toEqual(["x64"]);
  });

  it("snapshots 段带 peer 后缀的 key 不应用于读取 resolution（resolution 必须取自 packages 段原始 key）", async () => {
    // 关键边界：main 在 snapshots 中以 "main@1.0.0(peer-a@2.0.0)" 出现，
    // 但 resolution 只存在于 packages 段的 "main@1.0.0" 下。
    // 解析逻辑必须用 packages 的 key 取 resolution，而非 snapshots 的 key。
    const mainTarball = "https://registry.example.com/main/-/main-1.0.0.tgz";

    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "main@1.0.0": {
          resolution: {
            tarball: mainTarball,
          },
        },
      },
      snapshots: {
        "main@1.0.0(peer-a@2.0.0)": {},
      },
    } as never);

    const result = await parseLockFile(tempDir);

    // main 只出现一次（去重），且 tarball 命中 packages 段的真实地址
    const mains = result?.packages.filter((p) => p.name === "main") ?? [];
    expect(mains).toHaveLength(1);
    expect(mains[0]?.tarball).toBe(mainTarball);
  });

  // —— Phase 1：Peer 储备候选收集（纯本地，不联网）——
  it("应从 packages 段收集 peerDependencies 声明，并正确标注 optional / installed / declaredBy", async () => {
    // 场景：
    // - @scope/host@1.0.0 声明了两个 peer：
    //     @types/node (range '>=18'，并在 peerDependenciesMeta 标记 optional)
    //     sass        (range '*'，未标记 optional)
    // - packages 段同时存在 @types/node@18.19.130（任意版本存在即视为 installed=true）
    // - sass 在 packages 段不存在 -> installed=false
    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "@scope/host@1.0.0": {
          peerDependencies: {
            "@types/node": ">=18",
            sass: "*",
          },
          peerDependenciesMeta: {
            "@types/node": { optional: true },
          },
        },
        "@types/node@18.19.130": {},
      },
      snapshots: {
        "@scope/host@1.0.0": {},
      },
    } as never);

    const result = await parseLockFile(tempDir);

    // 必填字段存在且为数组（无 peer 声明时也应为空数组，这里非空）
    expect(Array.isArray(result?.peerReserveCandidates)).toBe(true);
    const candidates = result?.peerReserveCandidates ?? [];

    // @types/node：已安装（packages 段有任意版本）+ optional + range + 声明方
    const typesNode = candidates.find((c) => c.name === "@types/node");
    expect(typesNode).toBeDefined();
    expect(typesNode?.ranges).toContain(">=18");
    expect(typesNode?.optional).toBe(true);
    expect(typesNode?.installed).toBe(true);
    // declaredBy 含声明方的完整 spec（含 scope）
    expect(typesNode?.declaredBy).toContain("@scope/host@1.0.0");

    // sass：未安装 + 非 optional + range '*' + 声明方
    const sass = candidates.find((c) => c.name === "sass");
    expect(sass).toBeDefined();
    expect(sass?.ranges).toContain("*");
    expect(sass?.optional).toBe(false);
    expect(sass?.installed).toBe(false);
    expect(sass?.declaredBy).toContain("@scope/host@1.0.0");
  });

  it("无 peerDependencies 声明时，peerReserveCandidates 应为空数组（保持向后兼容）", async () => {
    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "lodash@4.17.21": {},
      },
    } as never);

    const result = await parseLockFile(tempDir);

    expect(result?.packages).toMatchObject([{ name: "lodash", version: "4.17.21" }]);
    expect(result?.peerReserveCandidates).toEqual([]);
  });

  it("同一 peer 被多个包声明时，ranges/declaredBy 应去重合并，optional 任一为真即真", async () => {
    // - host-a 与 host-b 都声明 react 作为 peer，range 不同；
    // - 仅 host-b 把 react 标记为 optional -> 最终 optional=true（或运算）。
    vi.mocked(readWantedLockfile).mockResolvedValue({
      packages: {
        "host-a@1.0.0": {
          peerDependencies: { react: ">=17" },
        },
        "host-b@2.0.0": {
          peerDependencies: { react: "*" },
          peerDependenciesMeta: { react: { optional: true } },
        },
      },
    } as never);

    const result = await parseLockFile(tempDir);
    const react = result?.peerReserveCandidates.find((c) => c.name === "react");

    expect(react).toBeDefined();
    // 两个 range 都保留（A2 策略=全收集，去重）
    expect(react?.ranges).toEqual(expect.arrayContaining([">=17", "*"]));
    expect(react?.ranges).toHaveLength(2);
    // 两个声明方都在
    expect(react?.declaredBy).toEqual(
      expect.arrayContaining(["host-a@1.0.0", "host-b@2.0.0"])
    );
    expect(react?.declaredBy).toHaveLength(2);
    // optional：host-b 标记 optional -> 合并为 true
    expect(react?.optional).toBe(true);
    // react 未在 packages 段 -> installed=false
    expect(react?.installed).toBe(false);
  });
});

describe("resolvePackageUrl", () => {
  it("当 pkg.tarball 存在时，应直接返回该 tarball", () => {
    const pkg: PackageInfo = {
      name: "lodash",
      version: "4.17.21",
      tarball: "https://registry.npmmirror.com/lodash/-/lodash-4.17.21.tgz",
    };

    expect(resolvePackageUrl(pkg)).toBe(pkg.tarball);
  });

  it("当 pkg.tarball 缺失时，应回退到 parsePackageTgzUrl 的硬拼结果", () => {
    const pkg: PackageInfo = { name: "lodash", version: "4.17.21" };

    expect(resolvePackageUrl(pkg)).toBe(
      "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz"
    );
  });

  it("scoped 包无 tarball 时也应正确回退", () => {
    const pkg: PackageInfo = {
      scope: "@scope",
      name: "pkg",
      version: "1.2.3",
    };

    expect(resolvePackageUrl(pkg)).toBe(
      "https://registry.npmjs.org/@scope/pkg/-/pkg-1.2.3.tgz"
    );
  });
});
