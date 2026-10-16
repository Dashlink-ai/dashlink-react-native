Pod::Spec.new do |s|
  s.name         = "dashlink-react-native"
  s.version      = "1.0.0"
  s.summary      = "React Native wrapper for the Dashlink iOS SDK."
  s.homepage     = "https://github.com/dashlink/dashlink-react-native"
  s.license      = { :type => "Apache-2.0" }
  s.authors      = { "Dashlink" => "hello@dashlink.ai" }
  s.source       = { :git => "https://github.com/dashlink/dashlink-react-native.git", :tag => s.version.to_s }
  s.ios.deployment_target = "13.0"
  s.swift_version = "5.9"
  s.source_files = "DashlinkModule.swift"
  s.dependency "React-Core"
  s.dependency "Dashlink", "~> 1.0.0"
end
