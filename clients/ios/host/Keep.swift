// What is remembered between starts, in the iPhone's Keychain. It never leaves this device: not in a
// backup, and not to iCloud.
import Foundation
import Security

enum Keep {
    static func saved() -> String { read("session") ?? "" }
    static func save(_ text: String) { write("session", text) }
    static func forget() { SecItemDelete(query("session") as CFDictionary) }

    /// What stays whoever is signed in, such as the language of the subtitles.
    static func kept() -> String { read("likes") ?? "" }
    static func keep(_ text: String) { write("likes", text) }

    /// This installation's random name, made the first time.
    static func device() -> String {
        if let id = read("device") { return id }
        let id = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        write("device", id)
        return id
    }

    private static func query(_ name: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "peebee", kSecAttrAccount: name]
    }

    private static func read(_ name: String) -> String? {
        var q = query(name), found: CFTypeRef?
        q[kSecReturnData] = true
        guard SecItemCopyMatching(q as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func write(_ name: String, _ text: String) {
        SecItemDelete(query(name) as CFDictionary)
        var q = query(name)
        q[kSecValueData] = Data(text.utf8)
        q[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let result = SecItemAdd(q as CFDictionary, nil)
        if result != errSecSuccess { NSLog("Peebee: could not remember the \(name): error \(result)") }
    }
}
