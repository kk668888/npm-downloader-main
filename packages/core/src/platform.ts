/**
 * npm 包平台匹配核心纯函数。
 *
 * 背景:npm 包通过 package.json 的 `os` / `cpu` / `libc` 字段声明所支持的平台。
 * 例如 `@esbuild/win32-x64` 的 package.json 含 `"os": ["win32"], "cpu": ["x64"]`,
 * `@rollup/rollup-darwin-arm64` 含 `"os": ["darwin"], "cpu": ["arm64"]`,
 * `lightningcss-linux-x64-gnu` 含 `"os": ["linux"], "cpu": ["x64"], "libc": ["glibc"]`。
 * 下载依赖时若不做平台过滤,会把所有平台的原生包都拉下来,浪费带宽,且多数平台
 * 对当前机器无用(例如 Windows 机器根本不会加载 darwin-arm64 的原生模块)。
 *
 * 设计目标:
 *   1. **纯函数**:`matchesPlatform` 完全 (input) => output,无副作用、无 IO,
 *      便于单测覆盖(platform.test.ts)。`detectCurrentPlatform` 仅读取 process
 *      全局状态,独立可验证。
 *   2. **npm 语义**:严格遵循 npm 对 os / cpu / libc 的解析规则,包括 `!` 前缀
 *      黑名单语义与"白名单 + 黑名单"混合判定。
 *   3. **libc 推断**:Linux 默认 glibc,Alpine / musl 用户可通过环境变量覆盖。
 *   4. **零隐式 any**:所有公共函数签名严格 TS,参数 / 返回值类型完整标注。
 */

/**
 * 当前运行平台的描述三元组。
 *
 * @property os   process.platform 的值,如 "win32" / "linux" / "darwin"
 * @property cpu  process.arch 的值,如 "x64" / "arm64" / "ia32"
 * @property libc C 库约定,仅 linux 有意义(如 "glibc" / "musl");
 *                非 linux 平台为 undefined(libc 维度不参与过滤)
 */
export interface CurrentPlatform {
  os: string;
  cpu: string;
  libc: string | undefined;
}

/**
 * npm manifest 中平台相关字段的子集。对应 package.json 的 `os` / `cpu` / `libc`。
 *
 * 仅声明平台相关字段,允许调用方传入 manifest 子集(或完整 manifest 的结构子类型),
 * 避免把整个 manifest 类型强耦合到本模块。字段全部 `readonly`,鼓励不可变消费。
 */
export interface ManifestPlatformFields {
  /** package.json 的 `os` 字段,如 ["linux"] 或 ["!win32"] */
  readonly os?: readonly string[];
  /** package.json 的 `cpu` 字段,如 ["x64"] 或 ["!arm64"] */
  readonly cpu?: readonly string[];
  /** package.json 的 `libc` 字段(linux 专用),如 ["glibc"] 或 ["musl"] */
  readonly libc?: readonly string[];
}

/**
 * 判定单个维度(os / cpu / libc)的 npm values 是否允许当前值。
 *
 * npm 语义(npm-inc/package-json-spec):
 *   1. values 缺失 / 空数组 → 视为"无限制",直接通过;
 *   2. `!` 前缀表示黑名单否定,如 `["!win32"]` 表示"不允许 win32";
 *   3. 白名单(无 `!` 前缀)+ 黑名单(`!` 前缀)混合判定:
 *      a) 黑名单优先:当前值命中任一黑名单条目 → 立即否决(false);
 *      b) 存在白名单条目时:当前值必须命中白名单才通过;
 *      c) 不存在白名单条目(全负)时:不被黑名单否决即通过(true)。
 *
 * 该函数为纯函数,无副作用,可独立单测。
 *
 * @param values  manifest 中该维度的数组(可能含 `!` 前缀条目);undefined / 空均视为无限制
 * @param current 当前平台在该维度的值(如 "win32" / "x64" / "glibc")
 * @returns true 表示当前值通过该维度限制
 */
export function matchesPlatform(
  values: readonly string[] | undefined,
  current: string
): boolean {
  // —— 缺失 / 空数组 → 无限制,直接通过 ——
  if (!values || values.length === 0) {
    return true;
  }

  // —— 一次遍历完成白名单 / 黑名单分类(不可变:不修改入参 values)——
  const allowlist: string[] = [];
  const denylist: string[] = [];
  for (const raw of values) {
    // 防御性:跳过非 string / 空串条目(npm 实际不会产出,但避免脏数据误判)
    if (typeof raw !== "string" || raw.length === 0) {
      continue;
    }
    if (raw.startsWith("!")) {
      // 黑名单条目,去掉 `!` 前缀后保存比较值
      denylist.push(raw.slice(1));
    } else {
      allowlist.push(raw);
    }
  }

  // (a) 黑名单优先:命中任一黑名单条目立即否决
  if (denylist.includes(current)) {
    return false;
  }

  // (b) 存在白名单时,当前值必须在白名单内才通过
  if (allowlist.length > 0) {
    return allowlist.includes(current);
  }

  // (c) 全负(只有黑名单)且未被否决 → 通过
  return true;
}

/**
 * 检测当前运行平台的 os / cpu / libc 三元组。
 *
 * 实现细节:
 *   - os:取 `process.platform`(如 "win32" / "linux" / "darwin");
 *   - cpu:取 `process.arch`(如 "x64" / "arm64" / "ia32");
 *   - libc:
 *     * 非 linux 平台返回 undefined(npm 对 libc 字段不限制,Windows / macOS
 *       不关心 C 库约定);
 *     * linux 默认 "glibc"(绝大多数发行版:Debian / Ubuntu / CentOS / Arch 等);
 *     * 支持环境变量 `NPM_DOWNLOADER_LIBC` 覆盖(Alpine / musl 用户可设为 "musl")。
 *
 * 局限:此处只做"基于 process 与环境变量"的静态推断,**不会**执行 `ldd` 之类
 * 的运行时探测。Alpine 容器或 musl 用户若希望走 musl 平台过滤,**必须显式设置**
 * `NPM_DOWNLOADER_LIBC=musl`(否则会被识别为 glibc,导致 musl-only 原生包被漏下)。
 *
 * @returns 描述当前平台的不可变对象
 */
export function detectCurrentPlatform(): CurrentPlatform {
  const os = process.platform;
  const cpu = process.arch;

  // —— libc 仅对 linux 有意义;非 linux 一律 undefined,从语义上不参与过滤 ——
  let libc: string | undefined;
  if (os === "linux") {
    // 环境变量优先:Alpine / musl 用户可显式指定,空串 / 缺失则回退默认 glibc
    const override = process.env["NPM_DOWNLOADER_LIBC"];
    libc = override && override.length > 0 ? override : "glibc";
  } else {
    libc = undefined;
  }

  // 不可变:始终构造新对象返回,调用方可安全持有 / 传递
  return { os, cpu, libc };
}

/**
 * 判定一个 npm manifest 在 os / cpu / libc 三个维度上是否兼容当前平台。
 *
 * 三个维度彼此独立且都需通过(逻辑 AND):
 *   - os   字段缺失 / 空或 `matchesPlatform` 通过;
 *   - cpu  字段缺失 / 空或 `matchesPlatform` 通过;
 *   - libc 仅当 `current.libc` 有值(linux 平台)时参与判定 —— 非 linux 平台
 *          跳过 libc 维度(与 npm 行为一致:libc 限制只对 linux 生效)。
 *
 * libc 维度的边界处理:
 *   - 非 linux 平台(current.libc === undefined):**跳过** libc 维度,通过;
 *     这避免了一个常见误判 —— 例如 macOS 上不会安装 `@esbuild/linux-x64`,
 *     因为 os 维度已经把 linux-only 包挡掉;若 manifest 仅声明 libc 限制
 *     (无 os 限制),non-linux 跳过 libc 是正确语义。
 *   - linux 平台(current.libc = "glibc" / "musl"):manifest 若声明 libc 限制,
 *     按 `matchesPlatform` 标准流程判定(白名单 / 黑名单 / 混合)。
 *
 * 为便于单测,`current` 默认走 `detectCurrentPlatform`,也可显式注入
 * (如测 linux + x64 + glibc 在不同 manifest 下的判定)。
 *
 * @param manifest npm manifest 的平台字段子集(只读)
 * @param current  当前平台三元组,默认走 `detectCurrentPlatform`
 * @returns true 表示维度均通过,适合在当前平台安装
 */
export function matchesCurrentPlatform(
  manifest: ManifestPlatformFields,
  current: CurrentPlatform = detectCurrentPlatform()
): boolean {
  // —— os 维度 ——
  if (!matchesPlatform(manifest.os, current.os)) {
    return false;
  }
  // —— cpu 维度 ——
  if (!matchesPlatform(manifest.cpu, current.cpu)) {
    return false;
  }
  // —— libc 维度:仅 linux 平台参与(非 linux 跳过,与 npm 行为一致) ——
  if (
    current.libc !== undefined &&
    !matchesPlatform(manifest.libc, current.libc)
  ) {
    return false;
  }
  return true;
}
