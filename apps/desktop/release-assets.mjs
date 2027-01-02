import { WINDOWS_ARCHITECTURES, windowsInstaller } from "./delivery-assets.mjs";

export const required = (version) => [
  ...WINDOWS_ARCHITECTURES.flatMap((arch) => [windowsInstaller(version, arch), `${windowsInstaller(version, arch)}.blockmap`]), "latest.yml",
  "install-storytree.ps1", "install-storytree.txt", "install-storytree-alpha.txt", "storytree-delivery.json",
];

export const uploads = (name) => /^(install-storytree(-alpha)?\.(ps1|txt)|storytree-delivery\.json|latest\.yml)$/.test(name) || /\.(exe|exe\.blockmap)$/.test(name);

export function missingAssets(names, version) {
  const present = new Set(names);
  return required(version).filter((name) => !present.has(name));
}
