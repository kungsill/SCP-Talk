import Flutter
import UIKit
import UserNotifications

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // Notifications shown while the app is open and taps on them reach the
    // plugins through FlutterAppDelegate (local notifications and ScpPushPlugin).
    UNUserNotificationCenter.current().delegate = self
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    if let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "ScpPushPlugin") {
      ScpPushPlugin.register(with: registrar)
    }
  }
}

/// Push notifications on iPhone, through Apple (no Firebase): the same channel
/// and methods as Android's MainActivity. The device token goes to the server
/// as "apns:<hex>"; a tapped notification opens its chat, meeting or call.
public final class ScpPushPlugin: NSObject, FlutterPlugin {
  private let channel: FlutterMethodChannel
  private var token: String?
  private var waiting: [FlutterResult] = []
  private var pendingTarget: String?

  init(channel: FlutterMethodChannel) {
    self.channel = channel
  }

  public static func register(with registrar: FlutterPluginRegistrar) {
    let channel = FlutterMethodChannel(name: "th.scp.talk/push", binaryMessenger: registrar.messenger())
    let instance = ScpPushPlugin(channel: channel)
    registrar.addMethodCallDelegate(instance, channel: channel)
    registrar.addApplicationDelegate(instance)
  }

  public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "initialize":
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in
        DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
      }
      result(nil)
    case "initialTarget":
      result(pendingTarget)
      pendingTarget = nil
    case "getToken":
      if let token = token {
        result(token)
      } else {
        waiting.append(result)
      }
    case "deleteToken":
      UIApplication.shared.unregisterForRemoteNotifications()
      token = nil
      result(nil)
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    let value = "apns:" + deviceToken.map { String(format: "%02x", $0) }.joined()
    token = value
    waiting.forEach { $0(value) }
    waiting.removeAll()
    channel.invokeMethod("token", arguments: value)
  }

  public func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    waiting.forEach { $0(nil) }
    waiting.removeAll()
  }

  /// Sent by the SCP Talk server (the app's own local notifications have no "aps").
  private static func fromServer(_ info: [AnyHashable: Any]) -> Bool {
    return info["aps"] != nil
  }

  private static func target(_ info: [AnyHashable: Any]) -> String? {
    if let call = info["callId"] as? String { return "call:\(call)" }
    if let conv = info["conversationId"] as? String { return "conv:\(conv)" }
    if let meeting = info["meetingId"] as? String { return "meeting:\(meeting)" }
    return nil
  }

  public func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    // While the app is open it shows its own notification (and stays quiet in "do not disturb").
    if ScpPushPlugin.fromServer(notification.request.content.userInfo) {
      completionHandler([])
    }
  }

  public func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let info = response.notification.request.content.userInfo
    guard ScpPushPlugin.fromServer(info) else { return }
    if let target = ScpPushPlugin.target(info) {
      pendingTarget = target
      channel.invokeMethod("opened", arguments: target)
    }
    completionHandler()
  }
}
