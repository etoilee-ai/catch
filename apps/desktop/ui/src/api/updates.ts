/** A release on the running app's update channel. A background download is separate from user-requested installation. */
export interface AppUpdate {
  version: string;
  notes: string;
  /** A fraction of the package, or null when the server did not report its size. */
  download(onProgress: (fraction: number | null) => void): Promise<void>;
  install(): Promise<void>;
  close(): Promise<void>;
}

export interface UpdateChannel {
  check(): Promise<AppUpdate | null>;
  restart(): Promise<void>;
}
