import AVFoundation
import CallKit
import Flutter
import PushKit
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
    // Before anything else: a VoIP push may be what launched the app, and iOS
    // wants the call reported at once.
    ScpCallKit.shared.start()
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
    ScpCallKit.shared.send = { [weak instance] method, arguments in
      instance?.channel.invokeMethod(method, arguments: arguments)
    }
  }

  public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "initialize":
      if let args = call.arguments as? [String: Any], let server = args["server"] as? String, !server.isEmpty {
        UserDefaults.standard.set(server, forKey: ScpCallKit.serverKey) // for declining a call before the app runs
      }
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in
        DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
      }
      result(nil)
    case "initialTarget":
      result(pendingTarget ?? ScpCallKit.shared.takeTarget())
      pendingTarget = nil
    case "getVoipToken":
      result(ScpCallKit.shared.voipToken)
    case "callShown":
      if let id = call.arguments as? String { ScpCallKit.shared.shown(id) }
      result(nil)
    case "endCall":
      if let id = call.arguments as? String { ScpCallKit.shared.endFromApp(id) }
      result(nil)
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

/// Incoming calls on the iPhone's own full-screen call screen (CallKit), woken
/// by a VoIP push from the server even when SCP Talk is closed. Answering opens
/// the app's call screen ("answer:<id>"); declining tells the server with the
/// token the push carried, so it works before the app (and its sign-in) runs.
/// The phone shows "SCP Talk", never who is calling: names do not go to Apple.
final class ScpCallKit: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
  static let shared = ScpCallKit()
  static let serverKey = "scp.server"

  /// The app's Dart side, once it runs: "token", "opened", "ringing", "hangup".
  var send: ((String, Any?) -> Void)?
  private(set) var voipToken: String?
  private var pendingTarget: String?

  private let registry = PKPushRegistry(queue: .main)
  private let provider: CXProvider
  private let controller = CXCallController()
  private var calls: [UUID: [String: String]] = [:]
  private var answered: Set<UUID> = []
  private var onScreen: Set<UUID> = [] // the app's call screen is open for it
  private var quiet: Set<UUID> = [] // ended by the app itself: nothing to tell anyone

  private override init() {
    let config = CXProviderConfiguration()
    config.supportsVideo = true
    config.maximumCallGroups = 1
    config.maximumCallsPerCallGroup = 1
    config.supportedHandleTypes = [.generic]
    config.includesCallsInRecents = false
    provider = CXProvider(configuration: config)
    super.init()
    provider.setDelegate(self, queue: nil)
  }

  func start() {
    registry.delegate = self
    registry.desiredPushTypes = [.voIP]
  }

  func takeTarget() -> String? {
    defer { pendingTarget = nil }
    return pendingTarget
  }

  private func uuid(of callId: String) -> UUID? {
    return calls.first(where: { $0.value["callId"] == callId })?.key
  }

  private func forget(_ uuid: UUID) {
    calls[uuid] = nil
    answered.remove(uuid)
    onScreen.remove(uuid)
    quiet.remove(uuid)
  }

  private func update(_ fields: [String: String]) -> CXCallUpdate {
    let video = fields["kind"] == "video"
    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: "SCP Talk")
    update.localizedCallerName = video ? "SCP Talk · วิดีโอคอล" : "SCP Talk · สายเรียกเข้า"
    update.hasVideo = video
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false
    return update
  }

  // MARK: PushKit

  func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
    let value = "voip:" + pushCredentials.token.map { String(format: "%02x", $0) }.joined()
    voipToken = value
    send?("token", value)
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    voipToken = nil
  }

  func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
    var fields: [String: String] = [:]
    for (key, value) in payload.dictionaryPayload {
      if let k = key as? String, let v = value as? String { fields[k] = v }
    }
    let callId = fields["callId"] ?? ""
    if let known = uuid(of: callId) {
      if fields["type"] == "call.end" { // the caller gave up, or it was answered elsewhere
        provider.reportCall(with: known, endedAt: nil, reason: answered.contains(known) ? .remoteEnded : .answeredElsewhere)
        if answered.contains(known) { send?("hangup", callId) }
        forget(known)
      }
      completion()
      return
    }
    // iOS requires a call reported for every VoIP push, even one about a call
    // this phone never rang for: show it and end it at once.
    let uuid = UUID()
    if fields["type"] != "call" || callId.isEmpty {
      provider.reportNewIncomingCall(with: uuid, update: update(fields)) { _ in
        self.provider.reportCall(with: uuid, endedAt: nil, reason: .remoteEnded)
        completion()
      }
      return
    }
    calls[uuid] = fields
    provider.reportNewIncomingCall(with: uuid, update: update(fields)) { error in
      DispatchQueue.main.async {
        if error != nil {
          self.forget(uuid) // a Focus mode or a blocked caller: not ringing
        } else {
          self.send?("ringing", callId)
        }
        completion()
      }
    }
    // The server ends an unanswered call sooner; this only stops a lost one.
    DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [weak self] in
      guard let self = self, self.calls[uuid] != nil, !self.answered.contains(uuid) else { return }
      self.provider.reportCall(with: uuid, endedAt: nil, reason: .unanswered)
      self.forget(uuid)
    }
  }

  // MARK: CallKit

  func providerDidReset(_ provider: CXProvider) {
    calls.removeAll()
    answered.removeAll()
    onScreen.removeAll()
    quiet.removeAll()
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    let uuid = action.callUUID
    guard let fields = calls[uuid], let callId = fields["callId"] else {
      action.fail()
      return
    }
    answered.insert(uuid)
    try? AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: fields["kind"] == "video" ? .videoChat : .voiceChat, options: [.allowBluetooth])
    action.fulfill()
    // The app's call screen joins the call; from the lock screen that happens
    // once the phone is unlocked and SCP Talk opens.
    pendingTarget = "answer:\(callId)"
    send?("opened", pendingTarget)
    DispatchQueue.main.asyncAfter(deadline: .now() + 90) { [weak self] in
      guard let self = self, self.calls[uuid] != nil, !self.onScreen.contains(uuid) else { return }
      self.endQuietly(uuid) // never opened: do not leave a call showing on the phone
    }
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    let uuid = action.callUUID
    if let fields = calls[uuid], let callId = fields["callId"], !quiet.contains(uuid) {
      if answered.contains(uuid) {
        send?("hangup", callId) // hung up from the phone's call screen
      } else {
        decline(callId: callId, token: fields["declineToken"])
      }
    }
    forget(uuid)
    action.fulfill()
  }

  // MARK: From the app

  /// The app's call screen is open for this call.
  func shown(_ callId: String) {
    if let uuid = uuid(of: callId) { onScreen.insert(uuid) }
  }

  /// The app's call screen closed, or the app answered or declined the call
  /// itself: take it off the phone's call screen without telling anyone.
  func endFromApp(_ callId: String) {
    if let uuid = uuid(of: callId) { endQuietly(uuid) }
  }

  private func endQuietly(_ uuid: UUID) {
    quiet.insert(uuid)
    controller.request(CXTransaction(action: CXEndCallAction(call: uuid))) { error in
      guard error != nil else { return }
      DispatchQueue.main.async {
        self.provider.reportCall(with: uuid, endedAt: nil, reason: .remoteEnded)
        self.forget(uuid)
      }
    }
  }

  private func decline(callId: String, token: String?) {
    guard let token = token,
          let server = UserDefaults.standard.string(forKey: ScpCallKit.serverKey),
          let id = callId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
          let url = URL(string: server.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/v1/calls/\(id)/push-decline")
    else { return }
    var request = URLRequest(url: url, timeoutInterval: 15)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONSerialization.data(withJSONObject: ["token": token])
    var task = UIBackgroundTaskIdentifier.invalid
    task = UIApplication.shared.beginBackgroundTask {
      UIApplication.shared.endBackgroundTask(task)
    }
    URLSession.shared.dataTask(with: request) { _, _, _ in
      DispatchQueue.main.async { UIApplication.shared.endBackgroundTask(task) }
    }.resume()
  }
}
