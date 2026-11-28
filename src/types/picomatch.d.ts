/** Minimal local typings for picomatch (package ships no types). */
declare module 'picomatch' {
  export interface PicomatchOptions {
    dot?: boolean;
    nocase?: boolean;
    strictSlashes?: boolean;
  }
  export type Matcher = (test: string) => boolean;
  interface Picomatch {
    (globs: string | readonly string[], options?: PicomatchOptions): Matcher;
    isMatch(str: string, patterns: string | readonly string[], options?: PicomatchOptions): boolean;
  }
  const picomatch: Picomatch;
  export default picomatch;
}
