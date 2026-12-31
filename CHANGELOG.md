# Changelog

## [0.7.0](https://github.com/Eversynced/pheebs-core/compare/pheebs-core-v0.6.0...pheebs-core-v0.7.0) (2026-12-31)


### Features

* add the team dollar savings to the judgement section ([be72981](https://github.com/Eversynced/pheebs-core/commit/be72981367cfae34acc1d87851873a04d9a5c041))
* add the team dollar savings to the judgement section ([6567f95](https://github.com/Eversynced/pheebs-core/commit/6567f955a6e6d9f01f7ceb61c89706a9282c9b0d))
* add the team wholesale watch to the judgement section ([56fd75c](https://github.com/Eversynced/pheebs-core/commit/56fd75c6d1977fb98b6a00aa075e374f5cb9a145))
* add the team wholesale watch to the judgement section ([7a37226](https://github.com/Eversynced/pheebs-core/commit/7a37226dc38306d6fa735794e2fcc72857ea60c9))
* **team:** read only the history the caller fetched ([74194f9](https://github.com/Eversynced/pheebs-core/commit/74194f9cb44a802132a8efd6796e3bd3c39f469f))
* **team:** read only the history the caller fetched ([0dc9696](https://github.com/Eversynced/pheebs-core/commit/0dc96962e952c97ddccd8372ea382838232f68b6))


### Bug Fixes

* name only shared text codebase ids in the wholesale repo rows ([70b07f5](https://github.com/Eversynced/pheebs-core/commit/70b07f579f445658a64605ee07ab5ed86f5f5157))
* size usage rows without spreading them and describe the dollar savings once ([65a7a29](https://github.com/Eversynced/pheebs-core/commit/65a7a29b6bb58bc62fb64e5d62c2845930945bcb))

## [0.6.0](https://github.com/Eversynced/pheebs-core/compare/pheebs-core-v0.5.0...pheebs-core-v0.6.0) (2026-12-30)


### Features

* add the team judgement views ([144a685](https://github.com/Eversynced/pheebs-core/commit/144a6852b1dad5a80a417ecfb118be02b9192969))
* build the team judgement views from each developer's own report ([d3d638e](https://github.com/Eversynced/pheebs-core/commit/d3d638edbae8e088aebdfd4b8db27b4224dd5a45))
* build the team repertoire views from each developer's own rows ([06bc211](https://github.com/Eversynced/pheebs-core/commit/06bc2112175bdb8b238a229645a138b83bff2594))
* compute the recommended class split and effort suggestions locally ([febc809](https://github.com/Eversynced/pheebs-core/commit/febc809c725a6dbbd47a921886eceed20383a03f))
* count judged sessions by recommended class ([1f75306](https://github.com/Eversynced/pheebs-core/commit/1f753061a38bde7b8a466ef47de182fc7a3cfe52))
* suggest lower effort for over-provisioned sessions ([21fb627](https://github.com/Eversynced/pheebs-core/commit/21fb627ab5116f4ff1776a70df2cf8de033e40ee))


### Bug Fixes

* count every named developer's repair-heavy sessions in the team sum ([4ac14d0](https://github.com/Eversynced/pheebs-core/commit/4ac14d0e903e8f0807c12e500c505aeec17a728c))
* count every withheld developer in the team signals, whatever the window ([ef59dc4](https://github.com/Eversynced/pheebs-core/commit/ef59dc451b671dce015c4ac1d4995f192de61ac0))
* count only developers who add to the repair sum toward disclosure ([700dfc9](https://github.com/Eversynced/pheebs-core/commit/700dfc9ccf77946cd48b1a75f3f83ffba25d9b4c))
* ignore inherited keys when looking up a harness in the repertoire ([875076d](https://github.com/Eversynced/pheebs-core/commit/875076df484e57d51f6e8d6615ee96ce7c433b32))
* ignore inherited keys when looking up a harness in the repertoire ([9470f4e](https://github.com/Eversynced/pheebs-core/commit/9470f4e18ab9a7065f4192e7b58d01e7ed2db64c))
* leave withheld developers out of the team repair sum ([880b85f](https://github.com/Eversynced/pheebs-core/commit/880b85f227939a7f9277ce0b586fb41dcfec0a94))
* **model-fit:** class an unlisted Claude model by its family ([842d7fe](https://github.com/Eversynced/pheebs-core/commit/842d7fe1d9aec6c8799d85fd8c1fae772d58a420))
* **model-fit:** class an unlisted Claude model by its family ([843f10a](https://github.com/Eversynced/pheebs-core/commit/843f10a739df4281a35df203d540a73246949b4c))
* read a Windows developer in the team views as their own report does ([88d0c04](https://github.com/Eversynced/pheebs-core/commit/88d0c042711cb4744cac5525222da96dabc48d87))
* withhold team repair attribution when nobody adds to the sum ([978b7c8](https://github.com/Eversynced/pheebs-core/commit/978b7c83681e0cbe68710e1593e96d9c0d1b7c19))


### Performance Improvements

* group a developer's sessions by week without copying ([47e4c9c](https://github.com/Eversynced/pheebs-core/commit/47e4c9c0a3ae722547612471c46bda118cb008cf))

## [0.5.0](https://github.com/Eversynced/pheebs-core/compare/pheebs-core-v0.4.0...pheebs-core-v0.5.0) (2026-12-21)


### Features

* credit a review pass to the edited session it ran in ([b993efa](https://github.com/Eversynced/pheebs-core/commit/b993efa087523a2b38c711306b84a985a17812b3))
* credit a review pass to the edited session it ran in ([7f6571f](https://github.com/Eversynced/pheebs-core/commit/7f6571f4481f4134df85340edc37bb9ab8551fa4))
* leave sessions from clients that cannot record a review out of review_pass ([d1a8015](https://github.com/Eversynced/pheebs-core/commit/d1a80153716d1bc86180cdf752c45342bbd04523))

## [0.4.0](https://github.com/Eversynced/pheebs-core/compare/pheebs-core-v0.3.0...pheebs-core-v0.4.0) (2026-12-17)


### Features

* add token usage to the local report ([b7babf6](https://github.com/Eversynced/pheebs-core/commit/b7babf693e6f346785bce5f892d5bef4d8752cc4))
* count the sessions model fit leaves out as unsized ([2f237e5](https://github.com/Eversynced/pheebs-core/commit/2f237e51d9e098160fc62fad2ba7c6c45b76c48b))
* count the sessions model fit leaves out as unsized ([e9c9e9d](https://github.com/Eversynced/pheebs-core/commit/e9c9e9da292c7adaaf64a3147238570521644f87))


### Bug Fixes

* make the tokens section optional in the v2 report schema ([b53b5ad](https://github.com/Eversynced/pheebs-core/commit/b53b5ad7e26521789fc2ad8f01feeaaa3e2b89c8))

## [0.3.0](https://github.com/Eversynced/pheebs-core/compare/pheebs-core-v0.2.0...pheebs-core-v0.3.0) (2026-12-16)


### Features

* a window with no usage rows reads as no_usage, not as waiting for more data ([22f9725](https://github.com/Eversynced/pheebs-core/commit/22f97258879c63b9c3a66d482acd27a97c603106))
* add cache shares and the scope distribution to priced model fit ([43416aa](https://github.com/Eversynced/pheebs-core/commit/43416aa03b75edcb1fd8e46e4cac9eac391d6cc4))
* add cache shares and the scope distribution to priced model fit ([f2fc83c](https://github.com/Eversynced/pheebs-core/commit/f2fc83c10e654f66654e5ca38b163a45b409e172))
* an interrupted tool counts as a pushback ([751349b](https://github.com/Eversynced/pheebs-core/commit/751349be25d2a0bf2a4dd162107545b0c8c482c1))
* carry the counts behind pushback rate and refinement to repair ([b411fac](https://github.com/Eversynced/pheebs-core/commit/b411facd656042097dbbd75ec80f46696adda689))
* model fit from the models a session ran on ([eb44686](https://github.com/Eversynced/pheebs-core/commit/eb4468661acdd68cc78bafe0b10c0206f3e8de76))
* model fit from the models a session ran on ([98fa319](https://github.com/Eversynced/pheebs-core/commit/98fa31965d7092c67f7de6f1ccd8b5fcdf026ac4))
* price model fit savings with a caller-supplied Pricer ([7ccfe6a](https://github.com/Eversynced/pheebs-core/commit/7ccfe6ac22567a581011a76d579b98544a92e250))
* price model fit savings with a caller-supplied Pricer ([0d39921](https://github.com/Eversynced/pheebs-core/commit/0d3992160a86a1f0345aa716cbcf11bdedb9d8f3))
* pushback rate and refinement-to-repair from gated prompt labels ([64a4c68](https://github.com/Eversynced/pheebs-core/commit/64a4c68bdd558f69ed9dc2746dafc61101646217))
* pushback rate and refinement-to-repair from gated prompt labels ([e59f4a9](https://github.com/Eversynced/pheebs-core/commit/e59f4a908f820927f86c0afb8eb39e5e7d09d6f2))
* repair attribution from context, model fit and task scope ([3cd2d0e](https://github.com/Eversynced/pheebs-core/commit/3cd2d0ecf7b2ea0455a9c0795a38ce2b7eddd7a2))
* repair attribution from context, model fit and task scope ([4fe6509](https://github.com/Eversynced/pheebs-core/commit/4fe65095b555700917026893e52b31fed734bb11))
* the local report carries the judgement signals the events can compute ([1a10576](https://github.com/Eversynced/pheebs-core/commit/1a1057639bb035c30b6d2dea09c23c85a56a66e4))
* the local report carries the judgement signals the events can compute ([b7618cc](https://github.com/Eversynced/pheebs-core/commit/b7618ccda38578615e420c83e2b43d7aaa676425))
* wholesale-accept share of unchecked edited lines ([1f0265f](https://github.com/Eversynced/pheebs-core/commit/1f0265f810ab3f1e1234e05a6725830c021c89c1))
* wholesale-accept share of unchecked edited lines ([e699ac7](https://github.com/Eversynced/pheebs-core/commit/e699ac7c700e6d2506b99de19313dd99e2c68c67))


### Bug Fixes

* a failed check or a later edit clears the passed state a refinement needs ([9cce898](https://github.com/Eversynced/pheebs-core/commit/9cce8981dacb02b519bda68406535fb902f959f5))
* a session with a gated pushback is decided despite an unlabeled prompt ([6f80e29](https://github.com/Eversynced/pheebs-core/commit/6f80e2986a71438c76e20e750761ce5c61b4eae3))
* a session with no counted line is left out of the wholesale value and counts ([5ef354a](https://github.com/Eversynced/pheebs-core/commit/5ef354a1c0e8b8dffffc84d857935e0f6b38c017))
* an unclassified prompt takes no scope, so it no longer drops its session ([78fb8f9](https://github.com/Eversynced/pheebs-core/commit/78fb8f903736abdf5d81cfb3514f6eb23b078c49))
* count an unlabeled prompt as no pushback and report the sessions that had one ([7f4fa1f](https://github.com/Eversynced/pheebs-core/commit/7f4fa1f70dface7442298abfca7db94444702bdb))
* count an unlabeled prompt as no signal for wholesale accept, report who had one, and keep the interrupt out of the pushback rate ([40f02b5](https://github.com/Eversynced/pheebs-core/commit/40f02b5542017428d0d1241f327574694911b072))
* count an unlabeled prompt as not a repair and report the sessions that depend on one ([758c611](https://github.com/Eversynced/pheebs-core/commit/758c611cc79ebfb1aaab864f25573d581e1ba065))
* every edited session enters the wholesale population, only unchallenged needs full labels ([bb41a5c](https://github.com/Eversynced/pheebs-core/commit/bb41a5cf7c2fc31822a9988465d77e3b8e3430ba))
* leave a session with no gated label out of pushback and refinement signals ([c90b930](https://github.com/Eversynced/pheebs-core/commit/c90b9309f9d8ce18cf37b7069ff378b95194ab84))
* leave a session with no gated label out of wholesale accept ([9a8cf88](https://github.com/Eversynced/pheebs-core/commit/9a8cf882669695b620a9ba5cf6f5974fe9452006))
* leave a session with no input count out of the cache shares too ([eb11dba](https://github.com/Eversynced/pheebs-core/commit/eb11dba4da33e40f988c02e80c07fc0fb5eefb77))
* leave sessions without cache counts out of the cache shares, read hits over all prompt tokens and drop the write share ([244537e](https://github.com/Eversynced/pheebs-core/commit/244537e6228a89ccf6aafdd6816fc05021877e3f))
* pass the gate to verification coverage and carry the unlabeled counts in the schema ([1e53d5f](https://github.com/Eversynced/pheebs-core/commit/1e53d5ffca4cc7ebce3e637f9c8193d2cf928486))

## [0.2.0](https://github.com/Eversynced/pheebs-core/compare/pheebs-core-v0.1.0...pheebs-core-v0.2.0) (2026-12-02)


### Features

* add buildLocalReport and its golden test ([babf5eb](https://github.com/Eversynced/pheebs-core/commit/babf5ebbcff2bc5d48c3ccbad01a398be95e907d))
* add the report schema and document the package ([d875d01](https://github.com/Eversynced/pheebs-core/commit/d875d019e620d643096482e71fb75ecc398fe29a))
* make the package ready to publish ([a131bf6](https://github.com/Eversynced/pheebs-core/commit/a131bf6c313f07a2a227168c368c5dfbe9ccf5af))
* move the repertoire and verification readers in ([4db83c3](https://github.com/Eversynced/pheebs-core/commit/4db83c3a4d660b333ecd117173d7e8d98b097d72))


### Bug Fixes

* check files out with LF so the golden report matches on Windows ([72e739f](https://github.com/Eversynced/pheebs-core/commit/72e739f4a0074b231568c4748fa074133e3c117b))
* document the option preconditions and tighten the schema tests ([6ce5033](https://github.com/Eversynced/pheebs-core/commit/6ce5033a99a6e26472cf34f091ab065b8fcd4b30))
