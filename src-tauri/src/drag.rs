// A native macOS drag of a promised file out of the window. The webview cannot start such a drag.
// The file is written when the user drops it, at the place of the drop.
use std::cell::RefCell;
use std::path::{Path, PathBuf};

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSApplication, NSBezierPath, NSColor, NSDragOperation, NSDraggingContext, NSDraggingItem,
    NSDraggingSession, NSDraggingSource, NSEvent, NSEventModifierFlags, NSEventType,
    NSFilePromiseProvider, NSFilePromiseProviderDelegate, NSFont, NSFontAttributeName,
    NSForegroundColorAttributeName, NSImage, NSLineBreakMode, NSMutableParagraphStyle,
    NSParagraphStyleAttributeName, NSStringDrawing, NSWindow, NSWorkspace,
};
use objc2_foundation::{
    NSArray, NSCocoaErrorDomain, NSDictionary, NSError, NSOperationQueue, NSPoint, NSRect, NSSize,
    NSString, NSURL,
};

use crate::sidecar::is_transfer_stopped;

pub type WriteDone = Box<dyn FnOnce(Result<(), String>) + Send>;
/// Writes the file to the path. Call the `WriteDone` on the main thread when the file is complete.
pub type WriteFile = Box<dyn Fn(PathBuf, WriteDone)>;

pub struct PromisedFile {
    pub name: String,
    pub write: WriteFile,
}

// The uniform type "any file content".
const PROMISED_FILE_TYPE: &str = "public.data";
// NSFileWriteUnknownError
const WRITE_FAILED_CODE: isize = 512;
// NSUserCancelledError. macOS shows no alert for it.
const USER_CANCELLED_CODE: isize = 3072;

const IMAGE_HEIGHT: f64 = 26.0;
const IMAGE_PADDING: f64 = 8.0;
const IMAGE_RADIUS: f64 = 7.0;
const ICON_SIZE: f64 = 16.0;
const ICON_GAP: f64 = 6.0;
const LABEL_FONT_SIZE: f64 = 12.0;
const LABEL_MAX_WIDTH: f64 = 260.0;
// The pointer holds the image at its icon.
const GRAB_OFFSET: f64 = IMAGE_PADDING + ICON_SIZE / 2.0;

struct CompletionBlock(RcBlock<dyn Fn(*mut NSError)>);
// SAFETY: the block is only called and released on the main thread. See `WriteFile`.
unsafe impl Send for CompletionBlock {}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "CentralDataDragSource"]
    #[ivars = PromisedFile]
    struct DragSource;

    unsafe impl NSObjectProtocol for DragSource {}

    unsafe impl NSDraggingSource for DragSource {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operation_mask(
            &self,
            _session: &NSDraggingSession,
            _context: NSDraggingContext,
        ) -> NSDragOperation {
            NSDragOperation::Copy
        }
    }

    unsafe impl NSFilePromiseProviderDelegate for DragSource {
        #[unsafe(method_id(filePromiseProvider:fileNameForType:))]
        fn file_name(
            &self,
            _provider: &NSFilePromiseProvider,
            _file_type: &NSString,
        ) -> Retained<NSString> {
            NSString::from_str(&self.ivars().name)
        }

        #[unsafe(method(filePromiseProvider:writePromiseToURL:completionHandler:))]
        fn write_promise(
            &self,
            _provider: &NSFilePromiseProvider,
            url: &NSURL,
            completion_handler: &DynBlock<dyn Fn(*mut NSError)>,
        ) {
            let Some(path) = url.path() else {
                completion_handler.call((Retained::as_ptr(&promise_error(WRITE_FAILED_CODE)) as *mut NSError,));
                return;
            };
            let completion = CompletionBlock(completion_handler.copy());
            let done: WriteDone = Box::new(move |result| {
                let completion = completion;
                match result {
                    Ok(()) => completion.0.call((std::ptr::null_mut(),)),
                    Err(reason) => {
                        let error = promise_error(promise_error_code(&reason));
                        completion.0.call((Retained::as_ptr(&error) as *mut NSError,))
                    }
                }
            });
            (self.ivars().write)(PathBuf::from(path.to_string()), done);
        }

        // The default queue is a background queue. The source is a main-thread object.
        #[unsafe(method_id(operationQueueForFilePromiseProvider:))]
        fn operation_queue(&self, _provider: &NSFilePromiseProvider) -> Retained<NSOperationQueue> {
            NSOperationQueue::mainQueue()
        }
    }
);

impl DragSource {
    fn new(mtm: MainThreadMarker, file: PromisedFile) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(file);
        unsafe { msg_send![super(this), init] }
    }
}

fn promise_error_code(reason: &str) -> isize {
    if is_transfer_stopped(reason) {
        return USER_CANCELLED_CODE;
    }
    WRITE_FAILED_CODE
}

fn promise_error(code: isize) -> Retained<NSError> {
    NSError::new(code, unsafe { NSCocoaErrorDomain })
}

thread_local! {
    // AppKit keeps only weak references to the source and to the promise delegate.
    static SOURCE: RefCell<Option<Retained<DragSource>>> = const { RefCell::new(None) };
}

// A drag session needs a mouse event. The command runs after the webview got the event,
// so the current event of the app can be a different one.
fn mouse_event(mtm: MainThreadMarker, window: &NSWindow) -> Option<Retained<NSEvent>> {
    let current = NSApplication::sharedApplication(mtm).currentEvent();
    if let Some(event) = current {
        let kind = event.r#type();
        if kind == NSEventType::LeftMouseDown || kind == NSEventType::LeftMouseDragged {
            return Some(event);
        }
    }
    NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::LeftMouseDragged,
        window.mouseLocationOutsideOfEventStream(),
        NSEventModifierFlags::empty(),
        0.0,
        window.windowNumber(),
        None,
        0,
        1,
        1.0,
    )
}

fn label_attributes() -> Retained<NSDictionary<NSString, AnyObject>> {
    let font = NSFont::systemFontOfSize(LABEL_FONT_SIZE);
    let color = NSColor::colorWithWhite_alpha(1.0, 0.92);
    let style = NSMutableParagraphStyle::new();
    style.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
    let keys = unsafe {
        [
            NSFontAttributeName,
            NSForegroundColorAttributeName,
            NSParagraphStyleAttributeName,
        ]
    };
    let values: [&AnyObject; 3] = [&font, &color, &style];
    NSDictionary::from_slices(&keys, &values)
}

/// The image that follows the pointer: the icon of the file type and the file name, like a list row.
pub fn drag_image(name: &str) -> Retained<NSImage> {
    let extension = Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().into_owned())
        .unwrap_or_default();
    #[allow(deprecated)]
    let icon = NSWorkspace::sharedWorkspace().iconForFileType(&NSString::from_str(&extension));
    let label = NSString::from_str(name);
    let attributes = label_attributes();
    let text = unsafe { label.sizeWithAttributes(Some(&attributes)) };
    let text_width = text.width.ceil().min(LABEL_MAX_WIDTH);
    let size = NSSize::new(
        IMAGE_PADDING + ICON_SIZE + ICON_GAP + text_width + IMAGE_PADDING,
        IMAGE_HEIGHT,
    );
    let draw = RcBlock::new(move |bounds: NSRect| -> Bool {
        let pill = NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(
            bounds,
            IMAGE_RADIUS,
            IMAGE_RADIUS,
        );
        NSColor::colorWithWhite_alpha(0.17, 0.94).setFill();
        pill.fill();
        icon.drawInRect(NSRect::new(
            NSPoint::new(IMAGE_PADDING, (IMAGE_HEIGHT - ICON_SIZE) / 2.0),
            NSSize::new(ICON_SIZE, ICON_SIZE),
        ));
        let text_rect = NSRect::new(
            NSPoint::new(
                IMAGE_PADDING + ICON_SIZE + ICON_GAP,
                (IMAGE_HEIGHT - text.height) / 2.0,
            ),
            NSSize::new(text_width, text.height),
        );
        unsafe { label.drawInRect_withAttributes(text_rect, Some(&attributes)) };
        Bool::YES
    });
    NSImage::imageWithSize_flipped_drawingHandler(size, false, &draw)
}

/// Starts the drag. Call it on the main thread while the mouse button is down.
pub fn start_promise_drag(ns_window: *mut std::ffi::c_void, file: PromisedFile) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("the drag must start on the main thread")?;
    if ns_window.is_null() {
        return Err("the window is not available".to_string());
    }
    let window: &NSWindow = unsafe { &*(ns_window as *const NSWindow) };
    let view = window.contentView().ok_or("the window has no content view")?;
    let event = mouse_event(mtm, window).ok_or("no mouse event for the drag")?;

    let image = drag_image(&file.name);
    let source = DragSource::new(mtm, file);
    let provider = NSFilePromiseProvider::initWithFileType_delegate(
        NSFilePromiseProvider::alloc(),
        &NSString::from_str(PROMISED_FILE_TYPE),
        ProtocolObject::from_ref(&*source),
    );
    let item = NSDraggingItem::initWithPasteboardWriter(
        NSDraggingItem::alloc(),
        ProtocolObject::from_ref(&*provider),
    );
    let pointer = view.convertPoint_fromView(event.locationInWindow(), None);
    let size = image.size();
    let frame = NSRect::new(
        NSPoint::new(pointer.x - GRAB_OFFSET, pointer.y - size.height / 2.0),
        size,
    );
    // SAFETY: the contents object is an NSImage, which AppKit accepts as the drag image.
    unsafe { item.setDraggingFrame_contents(frame, Some(&image)) };

    let items = NSArray::from_retained_slice(&[item]);
    view.beginDraggingSessionWithItems_event_source(
        &items,
        &event,
        ProtocolObject::from_ref(&*source),
    );
    SOURCE.with(|cell| cell.replace(Some(source)));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stopped_download_ends_the_promise_as_cancelled_and_not_as_a_failure() {
        assert_eq!(promise_error_code("-32011: The transfer was stopped."), USER_CANCELLED_CODE);
        assert_eq!(promise_error_code("-32000: HTTP 403"), WRITE_FAILED_CODE);
    }
}
