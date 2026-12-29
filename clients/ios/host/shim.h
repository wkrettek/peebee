// Between Blood's own BloodViewController and the app. build.sh compiles the controller with
// `blood_ios_open` and `blood_ios_event` renamed to these, so its file stays as Blood ships it.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "BloodApp.h"
#import "BloodViewController.h"
#import "ui_abi.h"

UiMetal *peebee_renderer(UIView *view);

/// Called on the main thread with the app's handle, once, before the first frame.
extern void (*peebee_opened)(uint64_t handle);
/// Called on the main thread after every event, when the app may want something. `kind` is what happened.
extern void (*peebee_stepped)(uint32_t kind);
enum { PEEBEE_TOUCHED = 4 };
