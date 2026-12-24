export interface BuildExtensionOptions {
  outDir?: string;
  firefoxGeckoId?: string;
}

export interface BuildExtensionResult {
  outDir: string;
  version: string;
  firefoxGeckoId: string;
  zips: {
    chromium: string;
    firefox: string;
  };
}

export function buildExtension(options?: BuildExtensionOptions): Promise<BuildExtensionResult>;
