#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(Dashlink, NSObject)
RCT_EXTERN_METHOD(getDynamicLink:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(handleUniversalLink:(NSString *)url
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end
