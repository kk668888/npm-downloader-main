/**
 * Represents information about an npm package.
 *
 * @property scope - (Optional) The scope of the package (e.g., "@types").
 * @property name - The name of the package.
 * @property version - The version of the package.
 * @property tarball - (Optional) 来自 pnpm-lock.yaml 中 packages 段的
 *   `resolution.tarball`，是镜像源/私有源等场景下的真实下载地址。
 *   缺失时下载侧需要回退到由 name/version 推断出的 URL（parsePackageTgzUrl）。
 * @property integrity - (Optional) 内容完整性 SRI 字符串，
 *   来源 = pnpm-lock.yaml 的 `resolution.integrity`，格式 `sha512-<base64>`。
 *   下载完成后据此对 tgz 字节流做哈希校验，与 pnpm 安装依赖时的完整性校验口径一致；
 *   任何篡改 / 损坏都会被立即识别，避免不可信 tgz 混入最终 ZIP。
 *   缺失时下载侧跳过校验并 warn（保持向后兼容，不破坏历史行为）。
 * @property os - (Optional) 平台过滤用，来源 = pnpm-lock.yaml packages 段**顶层**的
 *   `os` 字段（与 resolution/peerDependencies 平级，不在 resolution 内），
 *   形如 `["win32"]` / `["!linux"]`。语义同 package.json 的 `os` 字段。
 *   缺失表示该包不限制操作系统（通用包），平台过滤时一律保留。
 * @property cpu - (Optional) 平台过滤用，来源同 os（packages 段顶层 `cpu` 字段），
 *   形如 `["x64"]` / `["arm64"]`。缺失表示不限 CPU 架构。
 * @property libc - (Optional) 平台过滤用，来源同 os（packages 段顶层 `libc` 字段），
 *   仅 linux 平台参与判定，形如 `["glibc"]` / `["musl"]`。缺失表示不限 C 库。
 */
export interface PackageInfo {
  scope?: string;
  name: string;
  version: string;
  tarball?: string;
  integrity?: string;
  /** 平台过滤：npm os 字段（来源 lockfile packages 段顶层）。readonly 鼓励不可变消费 */
  readonly os?: readonly string[];
  /** 平台过滤：npm cpu 字段（来源 lockfile packages 段顶层） */
  readonly cpu?: readonly string[];
  /** 平台过滤：npm libc 字段，仅 linux 参与（来源 lockfile packages 段顶层） */
  readonly libc?: readonly string[];
}
export interface PackageUrlInfo extends PackageInfo {
  url: string;
}

/**
 * 被跳过的依赖项（非 registry 来源）
 */
export interface SkippedDep {
  /** lockfile 中的原始 key */
  raw: string;
  /** 推断的跳过原因 */
  reason: "workspace" | "file" | "link" | "git" | "alias" | "catalog" | "unknown";
}

/**
 * Peer 储备候选（Phase 1：纯本地收集，不联网、不下载）
 *
 * 背景：上传 lockfile 时，后续可能选择性地把 peerDependencies 声明的 peer
 * （及其依赖树）一并下载。Phase 1 仅负责“收集 peer 声明候选”，
 * 为下游决策（去重、是否补下、版本选择）提供结构化输入。
 *
 * A2 策略：全收集 —— 不做版本范围合并/取交，只把所有声明方的 range 去重后保留。
 *
 * @property name - peer 包全名（含 scope，如 `@types/node`；普通包即 name）
 * @property ranges - 所有声明该 peer 的 range 去重后的集合（如 `['>=18', '*']`）
 * @property optional - 是否在任意声明方的 peerDependenciesMeta 中被标记 optional
 * @property declaredBy - 声明它的包列表（每项为 `name@version` 或 `scope/name@version`）
 * @property installed - 该 name 是否已在 packages 段（任意版本）存在，供下游去重/决策参考
 */
export interface PeerReserveCandidate {
  /** peer 包全名（含 scope，如 @types/node；普通包即 name） */
  name: string;
  /** 所有声明该 peer 的 range 去重（如 ['>=18', '*']）。A2 策略=全收集 */
  ranges: string[];
  /** 是否在任意 peerDependenciesMeta 中被标记 optional */
  optional: boolean;
  /** 声明它的包列表（每项为 name@version 或 scope/name@version） */
  declaredBy: string[];
  /** 该 name 是否已在 packages 段（任意版本）存在 —— 供下游去重/决策参考 */
  installed: boolean;
}

/**
 * lockfile 解析结果（含统计）
 */
export interface LockfileParseResult {
  /** 成功解析的 registry 包 */
  packages: PackageInfo[];
  /** 总条目数（lockfile.packages 的 key 数量） */
  totalEntries: number;
  /** 被跳过的依赖列表 */
  skipped: SkippedDep[];
  /**
   * Peer 储备候选（Phase 1）。必填，无 peer 声明时为空数组。
   * 下游可据此决定是否补下 peer 及其依赖树。
   */
  peerReserveCandidates: PeerReserveCandidate[];
}
