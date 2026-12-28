#import <AppKit/AppKit.h>

// The same artwork as the phone, inset to the Mac's 824 pt icon grid.
static NSImage *peebee_icon(void) {
    static const unsigned char png[] = {
#embed "../ios/host/Assets.xcassets/AppIcon.appiconset/icon.png"
    };
    NSImage *art = [[NSImage alloc] initWithData:[NSData dataWithBytes:png length:sizeof png]];
    return [NSImage imageWithSize:NSMakeSize(1024, 1024) flipped:NO drawingHandler:^BOOL(NSRect bounds) {
        NSRect face = NSInsetRect(bounds, 100, 100);
        NSBezierPath *edge = [NSBezierPath bezierPathWithRoundedRect:face xRadius:185 yRadius:185];
        [NSGraphicsContext saveGraphicsState];
        NSShadow *shadow = [NSShadow new];
        shadow.shadowOffset = NSMakeSize(0, -12);
        shadow.shadowBlurRadius = 20;
        shadow.shadowColor = [NSColor colorWithWhite:0 alpha:0.28];
        [shadow set];
        [edge fill];
        [NSGraphicsContext restoreGraphicsState];
        [edge addClip];
        [art drawInRect:face];
        return YES;
    }];
}
