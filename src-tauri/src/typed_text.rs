use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_foundation::{NSDictionary, NSNumber, NSString, NSUserDefaults};

// WebKit reads these keys before it uses the macOS text settings of the user (TextCheckerMac.mm).
pub const WEBKIT_TEXT_CHANGES: [&str; 4] = [
    "WebAutomaticSpellingCorrectionEnabled",
    "WebAutomaticTextReplacementEnabled",
    "WebAutomaticQuoteSubstitutionEnabled",
    "WebAutomaticDashSubstitutionEnabled",
];

/// The fields of the app hold names, URLs and paths, so WebKit must not change the typed text.
/// Call this before the first webview is made. It does not write to the stored preferences.
pub fn leave_typed_text_alone() {
    let off = NSNumber::new_bool(false);
    let keys: Vec<Retained<NSString>> = WEBKIT_TEXT_CHANGES
        .iter()
        .map(|key| NSString::from_str(key))
        .collect();
    let key_refs: Vec<&NSString> = keys.iter().map(|key| &**key).collect();
    let values: Vec<&AnyObject> = keys.iter().map(|_| -> &AnyObject { &off }).collect();
    let registration = NSDictionary::from_slices(&key_refs, &values);
    // SAFETY: the dictionary holds only string keys and number values, which are property-list types.
    unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&registration) };
}
