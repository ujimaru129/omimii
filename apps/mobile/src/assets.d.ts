// Bundled image assets resolve to a module id that <Image source> accepts.
declare module "*.png" {
  const id: number;
  export default id;
}
declare module "*.jpg" {
  const id: number;
  export default id;
}
declare module "*.ttf" {
  const id: number;
  export default id;
}
declare module "*.m4a" {
  const value: number;
  export default value;
}
