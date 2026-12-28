#import <XCTest/XCTest.h>
#import "../host/Glide.h"

@interface GlideTests : XCTestCase
@end

@implementation GlideTests
- (void)testFlickCoastsAtTheSameRateAcrossDisplays {
    for (int hz = 60; hz <= 120; hz += 60) {
        Glide g = {0};
        glideBegin(&g, 0);
        glideMove(&g, -50, 0.05);
        glideRelease(&g, 0.05);
        double distance = 0;
        for (int i = 1; i <= hz / 2; i++) {
            distance += glideStep(&g, 0.05 + (double)i / hz, 0.998);
        }
        XCTAssertEqualWithAccuracy(distance, -316, 1);
        XCTAssertTrue(glideBegin(&g, 0.56));
        XCTAssertEqual(glideStep(&g, 0.57, 0.998), 0);
        XCTAssertFalse(glideBegin(&g, 0.58));
    }
}

- (void)testReleaseFollowsTheLastMovement {
    Glide g = {0};
    glideBegin(&g, 0);
    glideMove(&g, -30, 0.03);
    glideRelease(&g, 0.23);
    XCTAssertFalse(g.coasting);
    glideBegin(&g, 1);
    glideMove(&g, -30, 1.03);
    glideMove(&g, 20, 1.05);
    glideRelease(&g, 1.05);
    XCTAssertGreaterThan(glideStep(&g, 1.07, 0.998), 0);
}
@end
