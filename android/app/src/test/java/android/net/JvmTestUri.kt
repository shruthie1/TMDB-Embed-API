package android.net

import android.os.Parcel
import java.net.URI

/**
 * Test-only Uri for JVM unit tests. The android.jar stub's Uri.parse returns null
 * and getLastPathSegment returns null, so media3 code that reads a segment URI
 * (FileTypes.inferFileTypeFromUri) cannot be exercised without a real one. This
 * lives in android.net to reach Uri's package-private constructor.
 */
class JvmTestUri(private val s: String) : Uri() {
    private val u = URI(s)
    override fun isHierarchical() = true
    override fun isRelative() = u.scheme == null
    override fun getScheme(): String? = u.scheme
    override fun getSchemeSpecificPart(): String? = u.schemeSpecificPart
    override fun getEncodedSchemeSpecificPart(): String? = u.rawSchemeSpecificPart
    override fun getAuthority(): String? = u.authority
    override fun getEncodedAuthority(): String? = u.rawAuthority
    override fun getUserInfo(): String? = u.userInfo
    override fun getEncodedUserInfo(): String? = u.rawUserInfo
    override fun getHost(): String? = u.host
    override fun getPort() = u.port
    override fun getPath(): String? = u.path
    override fun getEncodedPath(): String? = u.rawPath
    override fun getQuery(): String? = u.query
    override fun getEncodedQuery(): String? = u.rawQuery
    override fun getFragment(): String? = u.fragment
    override fun getEncodedFragment(): String? = u.rawFragment
    override fun getPathSegments(): List<String> = (u.path ?: "").split('/').filter { it.isNotEmpty() }
    override fun getLastPathSegment(): String? = pathSegments.lastOrNull()
    override fun toString() = s
    override fun buildUpon(): Uri.Builder = throw UnsupportedOperationException()
    override fun describeContents() = 0
    override fun writeToParcel(dest: Parcel, flags: Int) = throw UnsupportedOperationException()
}
