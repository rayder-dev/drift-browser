// `.inject.js` files are imported as their text (see scripts/build-electron.mjs).
declare module "*.inject.js" {
  const source: string;
  export default source;
}
