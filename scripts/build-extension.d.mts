export interface BuildExtensionOptions {
  outDir?: string;
}

export interface BuildExtensionResult {
  outDir: string;
  version: string;
  zips: {
    chromium: string;
    firefox: string;
  };
}

export function buildExtension(options?: BuildExtensionOptions): Promise<BuildExtensionResult>;
