#include "icon.h"

int main(void) {
    @autoreleasepool {
        NSBitmapImageRep *image = [NSBitmapImageRep imageRepWithData:peebee_icon().TIFFRepresentation];
        NSData *png = [image representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        return !png || fwrite(png.bytes, 1, png.length, stdout) != png.length || fflush(stdout) != 0;
    }
}
