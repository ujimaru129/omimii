// Bundled image assets resolve to a module id that <Image source> accepts.
declare module "*.png" {
  const id: number;
  export default id;
}
