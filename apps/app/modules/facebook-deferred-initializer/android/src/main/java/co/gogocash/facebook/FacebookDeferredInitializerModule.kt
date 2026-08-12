package co.gogocash.facebook

import android.content.Context
import com.facebook.FacebookSdk
import com.facebook.login.LoginManager
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Initializes Meta only after the JavaScript caller has passed legal consent. */
class FacebookDeferredInitializerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FacebookDeferredInitializer")

    AsyncFunction("initialize") {
      initializeSdk(requireApplicationContext())
    }.runOnQueue(Queues.MAIN)

    // Unlike react-native-fbsdk-next's legacy void method, this crosses an
    // awaitable Expo promise boundary. JavaScript clears durable cleanup debt
    // only after the native logout call has completed on the main queue.
    AsyncFunction("logout") {
      LoginManager.getInstance().logOut()
    }.runOnQueue(Queues.MAIN)
  }

  private fun requireApplicationContext(): Context =
    appContext.reactContext?.applicationContext
      ?: throw ReactContextUnavailableException()

  @Suppress("DEPRECATION")
  private fun initializeSdk(context: Context) {
    if (!FacebookSdk.isInitialized()) {
      FacebookSdk.sdkInitialize(context)
    }
    FacebookSdk.fullyInitialize()
  }
}

private class ReactContextUnavailableException :
  CodedException("FacebookDeferredInitializer: React context is unavailable")
