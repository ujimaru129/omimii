import ExpoModulesCore

/**
 * Sets NSURLIsExcludedFromBackupKey on a folder of the app's offline files (ADR-0028), so iCloud
 * backups and computer (Finder / iTunes) backups do not carry the downloaded audio, the saved
 * bonuses or the encrypted photobooks. Set on a folder, the key covers everything inside it.
 * Returns whether the key reads back as set. UNVERIFIED on devices (verification.md C38).
 */
public class NoBackupModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NoBackup")

    AsyncFunction("excludeFromBackup") { (path: URL) -> Bool in
      var url = path
      guard url.isFileURL else {
        throw Exception(name: "ERR_NOT_FILE_URL", description: "not a file URL")
      }
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try url.setResourceValues(values)
      url.removeAllCachedResourceValues()
      return try url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true
    }
  }
}
