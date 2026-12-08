// Asks the user of the Mac to confirm with Touch ID, Apple Watch, or the login password.
use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_foundation::{NSError, NSString};
use objc2_local_authentication::{LAContext, LAError, LAPolicy};

type Outcome = Result<bool, String>;

// The user, the system, or the app closed the prompt. That is an answer, not a failure.
const CANCEL_CODES: [LAError; 3] = [
    LAError::UserCancel,
    LAError::SystemCancel,
    LAError::AppCancel,
];

fn outcome_of(success: bool, error: *mut NSError) -> Outcome {
    if success {
        return Ok(true);
    }
    // SAFETY: LocalAuthentication gives a valid error object or null.
    let Some(error) = (unsafe { error.as_ref() }) else {
        return Err("the device did not confirm".to_string());
    };
    if CANCEL_CODES.contains(&LAError(error.code())) {
        return Ok(false);
    }
    Err(error.localizedDescription().to_string())
}

/// `Ok(false)` means that the user closed the prompt.
/// macOS shows the reason as: "Central Data" is trying to <reason>.
pub async fn confirm(reason: &str) -> Outcome {
    let (sender, receiver) = tokio::sync::oneshot::channel::<Outcome>();
    {
        let context = unsafe { LAContext::new() };
        let sender = std::sync::Mutex::new(Some(sender));
        // The block holds the context, because a context that is released cancels its prompt.
        let keep_alive = context.clone();
        let reply = RcBlock::new(move |success: Bool, error: *mut NSError| {
            let _ = &keep_alive;
            if let Some(sender) = sender.lock().unwrap().take() {
                let _ = sender.send(outcome_of(success.as_bool(), error));
            }
        });
        // SAFETY: the block only sends a value through a channel, so any thread can call it.
        unsafe {
            context.evaluatePolicy_localizedReason_reply(
                LAPolicy::DeviceOwnerAuthentication,
                &NSString::from_str(reason),
                &reply,
            );
        }
    }
    receiver
        .await
        .map_err(|_| "the device did not answer".to_string())?
}
