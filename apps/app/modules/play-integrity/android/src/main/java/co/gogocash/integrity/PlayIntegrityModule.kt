package co.gogocash.integrity

import android.content.Context
import android.os.SystemClock
import com.google.android.play.core.integrity.IntegrityDialogRequest
import com.google.android.play.core.integrity.IntegrityManager
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.IntegrityServiceException
import com.google.android.play.core.integrity.IntegrityTokenRequest
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID

/**
 * Classic Play Integrity requests for money-moving actions.
 *
 * requestToken never rejects for an integrity failure: JavaScript receives
 * `{ ok: false, errorCode, remediable, handle }`, forwards the numeric code to
 * the API, and asks for a remediation dialog only when the server says which
 * one. The token crosses to JavaScript once and is never logged or persisted.
 */
class PlayIntegrityModule : Module() {
  private val handles = IntegrityHandleStore()

  private val integrityManager: IntegrityManager by lazy {
    IntegrityManagerFactory.create(requireContext().applicationContext)
  }

  override fun definition() = ModuleDefinition {
    Name("PlayIntegrity")

    AsyncFunction("requestToken") { nonce: String, cloudProjectNumber: String?, promise: Promise ->
      requestToken(nonce, cloudProjectNumber, promise)
    }

    // The dialog is drawn over the foreground Activity, so it is launched from
    // the main queue like the other Activity-bound calls in the local modules.
    AsyncFunction("showDialog") { handle: String, typeCode: Int, promise: Promise ->
      showDialog(handle, typeCode, promise)
    }.runOnQueue(Queues.MAIN)
  }

  private fun requireContext(): Context =
    appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private fun requestToken(nonce: String, cloudProjectNumber: String?, promise: Promise) {
    try {
      val builder = IntegrityTokenRequest.builder().setNonce(nonce)
      // Play-distributed apps do not need a Cloud project number; it is only
      // set when the API hands one out, and must match the Play Console link.
      val projectNumber = parseCloudProjectNumber(cloudProjectNumber)
      val request =
        if (projectNumber != null) {
          builder.setCloudProjectNumber(projectNumber).build()
        } else {
          builder.build()
        }
      integrityManager
        .requestIntegrityToken(request)
        .addOnSuccessListener { response ->
          val handle =
            handles.put(IntegrityDialogRequest.IntegrityResponse.TokenResponse(response))
          promise.resolve(
            mapOf(
              "ok" to true,
              "token" to response.token(),
              "handle" to handle,
            ),
          )
        }
        .addOnFailureListener { exception ->
          promise.resolve(failureResult(exception))
        }
        .addOnCanceledListener {
          promise.resolve(failureResult(null))
        }
    } catch (exception: Exception) {
      promise.resolve(failureResult(exception))
    }
  }

  private fun failureResult(exception: Exception?): Map<String, Any?> {
    if (exception is IntegrityServiceException) {
      val handle =
        handles.put(IntegrityDialogRequest.IntegrityResponse.ExceptionDetails(exception))
      return mapOf(
        "ok" to false,
        "errorCode" to exception.errorCode,
        "remediable" to exception.isRemediable,
        "handle" to handle,
      )
    }
    // Not a Play Integrity service error (cancelled task, lost React context):
    // report it as IntegrityErrorCode.INTERNAL_ERROR with nothing to remediate.
    return mapOf(
      "ok" to false,
      "errorCode" to INTERNAL_ERROR_CODE,
      "remediable" to false,
      "handle" to null,
    )
  }

  private fun showDialog(handle: String, typeCode: Int, promise: Promise) {
    // Play accepts each integrity response for one dialog only, so a handle is
    // good for exactly one showDialog call: it is consumed here whatever
    // happens next (no Activity, unsupported type code, or the dialog outcome).
    val response = handles.take(handle)
    val activity = appContext.currentActivity
    if (response == null || activity == null || typeCode !in DIALOG_TYPE_CODES) {
      promise.resolve(DIALOG_NOT_SHOWN)
      return
    }
    try {
      val request =
        IntegrityDialogRequest.builder()
          .setActivity(activity)
          .setTypeCode(typeCode)
          .setIntegrityResponse(response)
          .build()
      integrityManager
        .showDialog(request)
        .addOnSuccessListener { responseCode ->
          promise.resolve(responseCode ?: DIALOG_FAILED)
        }
        .addOnFailureListener {
          promise.resolve(DIALOG_FAILED)
        }
        .addOnCanceledListener {
          promise.resolve(DIALOG_FAILED)
        }
    } catch (_: Exception) {
      promise.resolve(DIALOG_FAILED)
    }
  }
}

/**
 * The last few integrity outcomes, in memory only, so JavaScript can ask for a
 * remediation dialog after the API has judged the token. Bounded (the oldest
 * is evicted) and expiring; nothing here outlives the process.
 */
private class IntegrityHandleStore {
  private class Entry(
    val response: IntegrityDialogRequest.IntegrityResponse,
    val storedAtMillis: Long,
  )

  private val entries = LinkedHashMap<String, Entry>()

  @Synchronized
  fun put(response: IntegrityDialogRequest.IntegrityResponse): String {
    val now = SystemClock.elapsedRealtime()
    pruneExpired(now)
    while (entries.size >= MAX_HANDLES) {
      entries.remove(entries.keys.first())
    }
    val handle = UUID.randomUUID().toString()
    entries[handle] = Entry(response, now)
    return handle
  }

  @Synchronized
  fun take(handle: String): IntegrityDialogRequest.IntegrityResponse? {
    pruneExpired(SystemClock.elapsedRealtime())
    return entries.remove(handle)?.response
  }

  private fun pruneExpired(now: Long) {
    val iterator = entries.values.iterator()
    while (iterator.hasNext()) {
      if (now - iterator.next().storedAtMillis >= HANDLE_TTL_MILLIS) {
        iterator.remove()
      }
    }
  }
}

private fun parseCloudProjectNumber(raw: String?): Long? =
  raw?.trim()?.toLongOrNull()?.takeIf { it > 0L }

private const val MAX_HANDLES = 8
private const val HANDLE_TTL_MILLIS = 10L * 60L * 1000L

/** IntegrityErrorCode.INTERNAL_ERROR. */
private const val INTERNAL_ERROR_CODE = -100

/** Unknown or expired handle, unsupported type code, or no foreground Activity. */
private const val DIALOG_NOT_SHOWN = -1

/** IntegrityDialogResponseCode.DIALOG_FAILED. */
private const val DIALOG_FAILED = 1

/** IntegrityDialogTypeCode: GET_LICENSED (1) through GET_STRONG_INTEGRITY (5). */
private val DIALOG_TYPE_CODES = 1..5
