import ExpoModulesCore
import UserNotifications

/**
 * Live Activity / Dynamic Island shell for GoGoTrack activation prompts.
 *
 * Full in-merchant detection requires Apple DeviceActivity + Family Controls
 * entitlement (see docs/gototrack-ios-deviceactivity-spike.md). Until approved,
 * we show a best-effort local notification when ActivityKit is unavailable.
 */
@Record
struct GototrackLiveActivityPayload {
  var merchantName: String
  var merchantId: String
  var detectionEventId: String?
  var offerId: Double
  var networkMerchantId: Double
  var packageName: String?
}

@ExpoModule("GototrackLiveActivity")
public final class GototrackLiveActivityModule: Module {
  private let promptNotificationId = "gototrack-activation-prompt"

  @JS
  func startActivationPrompt(payload: GototrackLiveActivityPayload) async {
    await presentActivationPrompt(payload)
  }

  @JS
  func endActivationPrompt() async {
    await clearActivationPrompt()
  }

  @JS
  func updateActivationPrompt(payload: GototrackLiveActivityPayload) async {
    await presentActivationPrompt(payload)
  }

  @MainActor
  private func presentActivationPrompt(_ payload: GototrackLiveActivityPayload) async {
    if #available(iOS 16.2, *) {
      // ActivityKit UI requires a widget extension + entitlement; defer until approved.
      NSLog("GoGoTrack Live Activity start requested (ActivityKit deferred): %@", payload.merchantId)
    }

    let merchantName = payload.merchantName.isEmpty ? payload.merchantId : payload.merchantName
    let content = UNMutableNotificationContent()
    content.title = "Cashback available"
    content.body = "Tap to activate cashback for \(merchantName)."
    content.sound = .default
    var userInfo: [String: Any] = [
      "merchantName": payload.merchantName,
      "merchantId": payload.merchantId,
      "offerId": payload.offerId,
      "networkMerchantId": payload.networkMerchantId,
    ]
    if let detectionEventId = payload.detectionEventId {
      userInfo["detectionEventId"] = detectionEventId
    }
    if let packageName = payload.packageName {
      userInfo["packageName"] = packageName
    }
    content.userInfo = userInfo

    let center = UNUserNotificationCenter.current()
    let settings = await center.notificationSettings()
    guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else {
      NSLog("GoGoTrack activation prompt skipped: notification permission not granted")
      return
    }

    let request = UNNotificationRequest(
      identifier: self.promptNotificationId,
      content: content,
      trigger: nil
    )

    do {
      try await center.add(request)
    } catch {
      NSLog("GoGoTrack activation prompt notification failed: %@", error.localizedDescription)
    }
  }

  @MainActor
  private func clearActivationPrompt() async {
    let center = UNUserNotificationCenter.current()
    center.removeDeliveredNotifications(withIdentifiers: [self.promptNotificationId])
    center.removePendingNotificationRequests(withIdentifiers: [self.promptNotificationId])
    NSLog("GoGoTrack Live Activity end requested")
  }
}
