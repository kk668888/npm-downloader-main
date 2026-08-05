/**
 * 平台过滤工具 —— P2
 *
 * 职责：
 *   在 lockfile 解析后的 packages 上执行"仅保留当前平台兼容包"的过滤，
 *   避免把所有平台的原生包（@esbuild/*、@rollup/rollup-*、lightningcss-* 等）
 *   全量下载，浪费带宽。
 *
 * 设计原则：
 *   - 全部为纯函数，无副作用，便于单测覆盖；
 *   - 严格 TS、零隐式 any；
 *   - immutability：始终返回新数组，绝不修改入参；
 *   - 复用 core 已实现的 `matchesCurrentPlatform`（npm 三步语义、libc 仅 linux 参与），
 *     **绝不重新实现**平台匹配逻辑（single source of truth）。
 *
 * 这些函数被 `lockfileController.processAll` 调用（peer 储备合并之后、audit 之前）。
 */

import {
  matchesCurrentPlatform,
  type ManifestPlatformFields,
  type PackageInfo,
} from "@npm-downloader/core";

/**
 * 宽松解析 allPlatforms 开关。
 *
 * 接受的"真"值：true / "true"（大小写不敏感） / "1"。
 * 其余（false / "false" / "0" / undefined / 任意字符串）一律视为 false。
 *
 * 默认 false = **仅下载当前平台**（P2 新默认，省带宽）；
 * true = 全平台下载（行为与 P2 之前完全一致，用于离线镜像分发到多平台）。
 *
 * 解析风格与 `parseIncludePeerReserveFlag` / `blockCritical` 完全一致：
 * 即便前端通过 multipart/form-data 传字符串，也能正确识别。
 *
 * @param raw 来自 req.body 的原始值（类型不确定，故用 unknown）
 * @returns 解析后的布尔值，默认 false
 */
export function parseAllPlatformsFlag(raw: unknown): boolean {
  if (typeof raw === "boolean") {
    return raw;
  }
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    return normalized === "true" || normalized === "1";
  }
  // number 1 视为 true，其他 number 视为 false（防御性，multipart 一般是字符串）
  if (typeof raw === "number") {
    return raw === 1;
  }
  return false;
}

/**
 * 从 PackageInfo 提取平台字段子集（os / cpu / libc），
 * 适配 core 的 `matchesCurrentPlatform` 入参类型 `ManifestPlatformFields`。
 *
 * 单独抽离此映射的目的：
 *   1) PackageInfo 含大量非平台字段（name/version/tarball/integrity/...），
 *      直接传入 matchesCurrentPlatform 会让函数签名耦合整个 PackageInfo；
 *   2) 集中映射点便于未来字段重命名 / 增加平台维度时只改一处。
 *
 * 不可变：仅读取 pkg 的平台字段，构造新对象返回，绝不修改入参。
 *
 * @param pkg lockfile 解析出的单个包（只读）
 * @returns 只含 os / cpu / libc 的字段子集（缺失字段不附加键）
 */
function extractPlatformFields(pkg: PackageInfo): ManifestPlatformFields {
  // 条件展开：os / cpu / libc 缺失时不附加该键（与 PackageInfo 语义一致）
  return {
    ...(pkg.os ? { os: pkg.os } : {}),
    ...(pkg.cpu ? { cpu: pkg.cpu } : {}),
    ...(pkg.libc ? { libc: pkg.libc } : {}),
  };
}

/**
 * 过滤 packages：仅保留兼容当前平台的包。
 *
 * 判定规则（完全委托 core.matchesCurrentPlatform）：
 *   - 通用包（无 os / cpu / libc）→ matchesCurrentPlatform 返回 true → 保留；
 *   - 平台专属包（声明了任一维度）→ 仅当三维度都通过当前平台才保留；
 *   - libc 维度仅 linux 平台参与（非 linux 跳过 libc 判定）。
 *
 * 当前平台通过 `detectCurrentPlatform()` 探测：
 *   os = process.platform；cpu = process.arch；
 *   libc 仅 linux 有值（默认 glibc，可通过 NPM_DOWNLOADER_LIBC=musl 覆盖）。
 *
 * 不可变（关键）：基于入参 packages 只读 filter 出新数组，绝不修改入参或其元素。
 *
 * @param packages peer 储备合并后的完整 packages（只读）
 * @returns 仅含当前平台兼容包的新数组（顺序保留）
 */
export function filterPackagesByCurrentPlatform(
  packages: ReadonlyArray<PackageInfo>
): PackageInfo[] {
  return packages.filter((pkg) =>
    matchesCurrentPlatform(extractPlatformFields(pkg))
  );
}
