require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

# Local Expo module of this app (ADR-0028): excludes the offline folders from backups.
Pod::Spec.new do |s|
  s.name           = 'NoBackup'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = package['license']
  s.author         = 'app'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }

  s.source_files = "**/*.{h,m,swift}"
end
