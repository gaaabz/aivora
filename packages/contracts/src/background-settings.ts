export interface BackgroundSettings {
  readonly keepInTray: boolean
  readonly preventSleep: boolean
}

export interface BackgroundState extends BackgroundSettings {
  readonly trayAvailable: boolean
}

export interface BackgroundBridge {
  backgroundSettings(): Promise<BackgroundState>
  changeBackgroundSettings(change: Partial<BackgroundSettings>): Promise<BackgroundState>
}
