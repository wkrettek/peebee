#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface AssRenderer : NSObject
- (nullable instancetype)initWithScript:(NSData *)script;
@property(nonatomic) CGSize videoSize;
- (BOOL)renderAt:(int64_t)milliseconds width:(int)width height:(int)height scale:(double)scale;
@property(nonatomic, readonly) CGRect rect;
@property(nonatomic, readonly, nullable) CGImageRef image;
@end

NS_ASSUME_NONNULL_END
