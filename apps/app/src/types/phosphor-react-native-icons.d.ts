// phosphor-react-native v3 publishes its per-icon entry points only as TSX
// source ("./src/icons/*" in its package.json exports), so importing them makes
// tsc check the library's own files. Its shared src/lib/icon-base.tsx passes
// `className` to react-native-svg's <Svg>, a prop react-native-svg 15 does not
// declare. This is the only declaration that source needs to compile here.
// Runtime is unchanged: the package's root entry point ships the same code.
import "react-native-svg";

declare module "react-native-svg" {
  interface SvgProps {
    className?: string;
  }
}
