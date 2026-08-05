import fs from "fs";
import os from "os";
import path from "path";
import {
  LockfileParseError,
  parseLockFile,
  parsePackage,
  parsePackageTgzUrl,
  resolvePackageUrl,
} from "../src/parser";
import type { PackageInfo } from "../src/types";

describe("parser module", () => {
  describe("parsePackage", () => {
    it("should return null for empty string", () => {
      expect(parsePackage("")).toBeNull();
    });

    it("should parse simple package string", () => {
      const input = "lodash@4.17.21";
      const result = parsePackage(input) as PackageInfo;
      expect(result).toEqual({ name: "lodash", version: "4.17.21" });
    });

    it("should parse scoped package string", () => {
      const input = "@scope/pkg@1.2.3";
      const result = parsePackage(input) as PackageInfo;
      expect(result).toEqual({
        scope: "@scope",
        name: "pkg",
        version: "1.2.3",
      });
    });

    it("应该兼容旧版 pnpm lockfile 的前导斜杠 key", () => {
      expect(parsePackage("/lodash@4.17.21")).toEqual({
        name: "lodash",
        version: "4.17.21",
      });

      expect(parsePackage("/@scope/pkg@1.2.3")).toEqual({
        scope: "@scope",
        name: "pkg",
        version: "1.2.3",
      });
    });
  });

  describe("parsePackageTgzUrl", () => {
    it("should generate correct URL for simple package", () => {
      const info: PackageInfo = { name: "lodash", version: "4.17.21" };
      const url = parsePackageTgzUrl(info);
      expect(url).toBe(
        "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz"
      );
    });

    it("should generate correct URL for scoped package", () => {
      const info: PackageInfo = {
        scope: "@scope",
        name: "pkg",
        version: "1.2.3",
      };
      const url = parsePackageTgzUrl(info);
      expect(url).toBe("https://registry.npmjs.org/@scope/pkg/-/pkg-1.2.3.tgz");
    });
  });

  describe("resolvePackageUrl", () => {
    it("当 pkg.tarball 存在时，应直接返回该 tarball（镜像源/私有源场景）", () => {
      const mirrorTarball =
        "https://registry.npmmirror.com/lodash/-/lodash-4.17.21.tgz";
      const info: PackageInfo = {
        name: "lodash",
        version: "4.17.21",
        tarball: mirrorTarball,
      };

      expect(resolvePackageUrl(info)).toBe(mirrorTarball);
    });

    it("当 pkg.tarball 缺失时，应回退到 parsePackageTgzUrl 的硬拼结果", () => {
      const info: PackageInfo = { name: "lodash", version: "4.17.21" };

      // fallback 必须与 parsePackageTgzUrl 完全一致
      expect(resolvePackageUrl(info)).toBe(parsePackageTgzUrl(info));
      expect(resolvePackageUrl(info)).toBe(
        "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz"
      );
    });
  });

  describe("parseLockFile", () => {
    const writeTempLockfile = (content: string): { dir: string; file: string } => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-downloader-lockfile-"));
      const file = path.join(dir, "pnpm-lock.yaml");
      fs.writeFileSync(file, content, "utf8");
      return { dir, file };
    };

    it("应该解析只有 packageManagerDependencies 的 pnpm 9 lockfile", async () => {
      const { dir, file } = writeTempLockfile(`---
lockfileVersion: '9.0'

importers:
  .:
    configDependencies: {}
    packageManagerDependencies:
      '@pnpm/exe':
        specifier: ^11.13.0
        version: 11.20.0
      pnpm:
        specifier: ^11.13.0
        version: 11.20.0

packages:
  '@pnpm/exe@11.20.0':
    resolution: {integrity: sha512-abc}
    hasBin: true
  pnpm@11.20.0:
    resolution: {integrity: sha512-def}
    engines: {node: '>=22.13'}
    hasBin: true

snapshots:
  '@pnpm/exe@11.20.0': {}
  pnpm@11.20.0: {}
`);

      try {
        const result = await parseLockFile(file);

        expect(result?.packages).toEqual([
          { scope: "@pnpm", name: "exe", version: "11.20.0", integrity: "sha512-abc" },
          { name: "pnpm", version: "11.20.0", integrity: "sha512-def" },
        ]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("应该解析旧版 pnpm lockfile 中带前导斜杠的 packages key", async () => {
      const { dir, file } = writeTempLockfile(`lockfileVersion: '5.4'

packages:
  /lodash@4.17.21:
    resolution: {integrity: sha512-lodash}
  /@scope/pkg@1.2.3:
    resolution: {integrity: sha512-scoped}
`);

      try {
        const result = await parseLockFile(file);

        expect(result?.packages).toEqual([
          { name: "lodash", version: "4.17.21", integrity: "sha512-lodash" },
          { scope: "@scope", name: "pkg", version: "1.2.3", integrity: "sha512-scoped" },
        ]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("应该从多文档 YAML 中选择 pnpm lockfile 文档继续解析", async () => {
      const { dir, file } = writeTempLockfile(`---
title: copied from markdown
---
lockfileVersion: '9.0'
packages:
  pnpm@11.20.0:
    resolution: {integrity: sha512-def}
snapshots:
  pnpm@11.20.0: {}
---
note: trailing markdown section
`);

      try {
        const result = await parseLockFile(file);

        expect(result?.packages).toEqual([
          { name: "pnpm", version: "11.20.0", integrity: "sha512-def" },
        ]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("多文档 YAML 中没有 pnpm lockfile 文档时应该给出明确错误", async () => {
      const { dir, file } = writeTempLockfile(`---
title: copied from markdown
---
note: no lockfile here
---
packages:
  lodash@4.17.21:
    resolution: {integrity: sha512-abc}
`);

      try {
        await expect(parseLockFile(file)).rejects.toThrow(LockfileParseError);
        await expect(parseLockFile(file)).rejects.toThrow(
          "Multiple YAML documents found, but none looks like a pnpm lockfile"
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
