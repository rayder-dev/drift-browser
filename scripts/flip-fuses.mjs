import { flipFuses, FuseVersion, FuseV1Options } from "@electron/fuses";

export default async function afterPack(context) {
  if (context.electronPlatformName !== "win32" && context.electronPlatformName !== "linux") return;
  const exe = context.electronPlatformName === "win32" ? `${context.appOutDir}/${context.packager.appInfo.productFilename}.exe` : `${context.appOutDir}/${context.packager.appInfo.productFilename}`;
  await flipFuses(exe, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
}
