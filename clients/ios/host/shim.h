#include "BloodApp.h"
#import "BloodViewController.h"
#import "ui_abi.h"
#import "AssRenderer.h"

UiMetal *peebee_renderer(UIView *view);

extern uint64_t (*peebee_open)(void);
extern void (*peebee_stepped)(bool showing, bool secret, UITextField *_Nonnull input, UIAccessibilityElement *_Nullable field);
